import { createClient } from './vendor/supabase.js';
import { newProfile, restoreProfile } from './core.js';
import { url, publishableKey, googleClientId } from './account-config.js?v=20';
import { formatProfileText } from './profile-export.js';

const clone = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Persist credentials only on the dedicated application origin. On other
// hosts (including previews on a shared GitHub Pages origin), keep them tab-local.
const dedicatedOrigin = location.origin === 'https://pomocnik.kaminskipawel.pl';
// Load Google's official library only when the sign-in dialog is opened.
let googleScript;
function loadGoogleIdentity() {
  if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
  if (!googleScript) {
    googleScript = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.referrerPolicy = 'strict-origin-when-cross-origin';
      const fail = () => { clearTimeout(timeout); script.remove(); reject(Error('Google unavailable')); };
      const timeout = setTimeout(fail, 15000);
      script.addEventListener('load', () => {
        clearTimeout(timeout);
        const api = window.google?.accounts?.id;
        if (api) resolve(api); else fail();
      }, { once:true });
      script.addEventListener('error', fail, { once:true });
      document.head.append(script);
    }).catch(error => { googleScript = null; throw error; });
  }
  return googleScript;
}
async function freshNonce() {
  const raw = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return { raw, hashed: Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('') };
}
const client = createClient(url, publishableKey, { auth: {
  persistSession: true, autoRefreshToken: true, detectSessionInUrl: false,
  ...(dedicatedOrigin ? {} : { storage: sessionStorage }),
  storageKey: 'moj-pomocnik-auth-v2'
} });

const validProfile = data => data && typeof data === 'object' &&
  Array.isArray(data.lists) && data.lists.every(l => l && typeof l.id === 'string' &&
    typeof l.title === 'string' && Array.isArray(l.items) && l.items.every(i => i && typeof i.id === 'string' && typeof i.text === 'string') &&
    l.reminder && typeof l.reminder === 'object') &&
  data.quote && typeof data.quote === 'object' && data.filters && typeof data.filters === 'object' &&
  Array.isArray(data.favorites) && typeof data.name === 'string';
const safe = data => {
  if (!validProfile(data)) throw Error('Nieprawidłowy format danych.');
  return restoreProfile(clone(data), null);
};
export function setupAccount({ getGuest, onProfile, onLoading, onStatus, teamName = id => id }) {
  const button = document.querySelector('#cloud-account');
  const dialog = document.querySelector('#account-dialog');
  const content = dialog.querySelector('#account-content');
  const status = dialog.querySelector('#account-status');
  let user = null, ready = false, revision = null, base = null, current = null, conflict = null;
  let timer, loading = false, inFlight = null, generation = 0, canImport = false;
  let googleGeneration = 0, signingIn = false, initializing = true;
  const cacheKey = id => 'moj-pomocnik-account-draft-v1:' + id;
  let lastStatus = '';
  function notify(text) {
    lastStatus = text;
    status.textContent = text;
    onStatus(user || initializing ? text : '');
  }
  function cache() {
    if (!user || !current || !ready) return;
    try { sessionStorage.setItem(cacheKey(user.id), JSON.stringify({ profile: current, base, revision })); }
    catch { notify('Brak miejsca na lokalną kopię; nie zamykaj aplikacji przed synchronizacją.'); }
  }
  function persist(profile) {
    if (!ready || !user) return;
    current = clone(profile);
    cache();
    if (same(current, base) || conflict) return;
    notify('Zmiany oczekują na synchronizację.');
    clearTimeout(timer);
    timer = setTimeout(() => { void flush(); }, 900);
  }
  async function getRemote(id) {
    const { data, error } = await client.from('helper_profiles').select('profile,revision').eq('user_id', id).maybeSingle();
    if (error) throw error;
    if (data) safe(data.profile);
    return data;
  }
  async function flush() {
    clearTimeout(timer);
    if (!user || !ready || !current || conflict || !navigator.onLine) return false;
    if (inFlight) return inFlight;
    if (same(current, base) && revision !== null) return true;
    const id = user.id, stamp = generation, snapshot = clone(current), expected = revision;
    inFlight = (async () => {
      try {
        const query = expected === null
          ? client.from('helper_profiles').insert({ user_id:id, profile:snapshot, revision:1 }).select('revision').single()
          : client.from('helper_profiles').update({ profile:snapshot, revision:expected+1, updated_at:new Date().toISOString() })
              .eq('user_id',id).eq('revision',expected).select('revision').maybeSingle();
        const { data, error } = await query;
        if (stamp !== generation || user?.id !== id) return false;
        if (error && error.code !== '23505') throw error;
        if (!data) {
          const remote = await getRemote(id);
          if (stamp !== generation || user?.id !== id) return false;
          conflict = remote ?? { profile:newProfile(), revision:null };
          notify('Zmiany z innego urządzenia: wybierz, którą wersję zachować.');
          draw();
          return false;
        }
        revision = data.revision;
        base = snapshot;
        cache();
        notify(same(current, base) ? 'Zsynchronizowano.' : 'Zmiany oczekują na synchronizację.');
        return true;
      } catch {
        if (stamp === generation) notify('Nie udało się zapisać w chmurze. Kopia pozostaje w otwartym oknie.');
        return false;
      }
    })();
    const result = await inFlight;
    if (stamp === generation) {
      inFlight = null;
      if (result && !same(current, base)) void flush();
    }
    return result;
  }
  async function pull() {
    if (!user || !ready || conflict || !navigator.onLine) return;
    if (inFlight || !same(current, base) || revision === null) { await flush(); return; }
    const id=user.id, stamp=generation;
    try {
      const remote = await getRemote(id);
      if (stamp !== generation || user?.id !== id || !same(current,base) || inFlight) return;
      if (remote && remote.revision !== revision) {
        revision=remote.revision; base=safe(remote.profile); current=clone(base);
        cache(); onProfile(current); notify('Pobrano dane z chmury.');
      }
    } catch { notify('Nie udało się sprawdzić nowych danych.'); }
  }
  async function enter(next) {
    const stamp=++generation;
    clearTimeout(timer); inFlight=null; conflict=null; ready=false; user=next; revision=null; base=null; current=null;
    button.textContent = next ? 'Moje konto' : 'Zaloguj przez Google';
    if (!next) {
      loading=false;
      onLoading(false); onProfile(getGuest()); notify(''); draw(); return;
    }
    loading=true; onLoading(true); onProfile(newProfile()); notify('Wczytuję profil…'); draw();
    let local=null;
    try { local=JSON.parse(sessionStorage.getItem(cacheKey(next.id))); } catch {}
    try {
      const remote = await getRemote(next.id);
      if (stamp!==generation) return;
      const snapshot=remote ? safe(remote.profile) : newProfile();
      revision=remote?.revision ?? null;
      base=remote ? clone(snapshot) : null;
      current=clone(snapshot);
      canImport=!remote;
      if (local && validProfile(local.profile) && !same(local.profile,local.base)) {
        current=safe(local.profile);
        if (local.revision !== revision) conflict=remote ?? { profile:newProfile(),revision:null };
      }
      ready=true; loading=false; onLoading(false); cache(); onProfile(current);
      notify(conflict ? 'Konflikt synchronizacji: wybierz wersję w Moje konto.' : 'Profil gotowy.');
      if (!conflict) void flush();
    } catch {
      if (stamp!==generation) return;
      if (local && validProfile(local.profile)) {
        try {
          current=safe(local.profile); base=local.base !== null ? safe(local.base) : null; revision=local.revision; ready=true;
          loading=false; onLoading(false); onProfile(current); notify('Offline: używasz kopii z tego okna.');
        } catch { notify('Nie można wczytać lokalnej kopii.'); }
      } else {
        notify('Nie można wczytać danych konta. Sprawdź internet i wybierz Ponów.');
      }
    }
    draw();
  }
  async function mountGoogle() {
    const target = content.querySelector('#google-signin');
    if (!target || user || initializing || !dialog.open || signingIn) return;
    const stamp = ++googleGeneration;
    const active = () => stamp === googleGeneration && target.isConnected && dialog.open && !user;
    target.textContent = 'Wczytuję przycisk Google…';
    try {
      const [api, nonce] = await Promise.all([loadGoogleIdentity(), freshNonce()]);
      if (!active()) return;
      let consumed = false;
      api.initialize({
        client_id: googleClientId,
        nonce: nonce.hashed,
        auto_select: false,
        ux_mode: 'popup',
        use_fedcm_for_button: true,
        callback: async response => {
          if (!active() || consumed || signingIn || typeof response?.credential !== 'string' || !response.credential) return;
          consumed = true;
          signingIn = true;
          let succeeded = false;
          target.textContent = 'Sprawdzam konto Google…';
          notify('Logowanie w toku…');
          try {
            const { data, error } = await client.auth.signInWithIdToken({
              provider: 'google', token: response.credential, nonce: nonce.raw
            });
            if (error || !data?.session) throw Error('Sign-in failed');
            succeeded = true;
            // onAuthStateChange loads the separate user profile.
            notify('Logowanie zakończone. Wczytuję profil…');
          } catch {
            notify('Nie udało się potwierdzić konta Google. Otwórz ponownie okno logowania i spróbuj jeszcze raz.');
          } finally {
            signingIn = false;
            if (!succeeded && active()) {
              // No automatic re-attempt. On failure, a fresh nonce is generated by the retry button.
              target.innerHTML = '<button type="button" class="button subtle" data-action="google-retry">Wczytaj przycisk ponownie</button>';
            }
          }
        }
      });
      target.textContent = '';
      api.renderButton(target, { theme:'outline', size:'large', text:'signin_with', shape:'rectangular', locale:'pl', logo_alignment:'left' });
    } catch {
      if (!active()) return;
      target.innerHTML = '<button type="button" class="button subtle" data-action="google-retry">Spróbuj wczytać Google ponownie</button>';
      notify('Nie udało się wczytać Google. Sprawdź internet lub otwórz stronę w Safari/Chrome.');
    }
  }
  function draw() {
    ++googleGeneration;
    if (initializing) {
      content.textContent = 'Sprawdzam zapisane logowanie…';
    } else if (user) {
      content.innerHTML='<p id="account-email" class="muted"></p><p>Twój profil, notatki, listy i ustawienia synchronizują się z chmurą. Na tym urządzeniu profil gościa pozostaje osobno.</p>'+
        (conflict ? '<div class="panel"><h3>Dwie różne wersje profilu</h3><p>Inne urządzenie zapisało zmiany. Pobierz kopię tej wersji, zanim wybierzesz jedną z nich.</p><div class="row"><button type="button" class="button subtle" data-action="export">Pobierz tę wersję (.txt)</button><button type="button" class="button subtle" data-action="remote">Wczytaj chmurę</button><button type="button" class="button" data-action="local">Zachowaj tę wersję</button></div></div>' :
          '<div class="row"><button class="button subtle" type="button" data-action="sync">'+(ready?'Synchronizuj teraz':'Ponów')+'</button>'+
          (ready && canImport ? '<button class="button subtle" type="button" data-action="import">Przenieś dane z tego urządzenia</button>' : '')+'</div>')+
        '<div class="row"><button class="button subtle" type="button" data-action="logout">Wyloguj</button></div>'+
        (ready&&!conflict?'<details class="account-data"><summary>Dane i prywatność</summary><p>Twoje dane zapisują się automatycznie. Jeśli chcesz mieć własną kopię notatek, list i ustawień, możesz pobrać czytelny dokument tekstowy na urządzenie. Nie jest to potrzebne do synchronizacji.</p><button class="button subtle" type="button" data-action="export">Pobierz moje dane (.txt)</button><p class="muted">Pytania dotyczące danych: <a href="mailto:opinia@kaminskipawel.pl">opinia@kaminskipawel.pl</a></p></details>':'');
      content.querySelector('#account-email').textContent=user.email??'';
    } else {
      content.innerHTML='<p>Zaloguj się swoim kontem Google, aby synchronizować notatki, zadania i ustawienia na różnych urządzeniach. Możesz również dalej korzystać z Mojego pomocnika bez konta.</p><div class="row" id="google-signin" aria-live="polite"></div><p class="muted">Na tym urządzeniu pozostaniesz zalogowany, dopóki się nie wylogujesz lub przeglądarka nie usunie danych witryny. Na współdzielonym urządzeniu wyloguj się po zakończeniu pracy. Jeśli okno Google się nie otwiera, użyj zwykłej karty Safari lub Chrome.</p><small>Wersja testowa: używaj przykładowych danych. Logowanie nie daje dostępu do Twojej poczty ani innych plików Google. Adres e-mail i dane profilu zapisują się w Supabase. Kontakt w sprawie danych: opinia@kaminskipawel.pl.</small>';
    }
    status.textContent=lastStatus;
    if (!user && dialog.open) void mountGoogle();
  }
  function exportDraft() {
    if (!current) return;
    const objectURL=URL.createObjectURL(new Blob(['\uFEFF', formatProfileText(current, teamName)],{type:'text/plain;charset=utf-8'}));
    const a=document.createElement('a'); a.href=objectURL; a.download='Moj-pomocnik-dane.txt'; a.click(); setTimeout(()=>URL.revokeObjectURL(objectURL),1000);
  }
  dialog.addEventListener('click',async e=>{
    const action=e.target.closest('button')?.dataset.action;
    if(action==='google-retry'&&!user){void mountGoogle();return;}
    if(!action||!user)return;
    if(action==='export'){exportDraft();return;}
    if(action==='sync'){
      if(!ready){await enter(user);return;}
      if(conflict)return;
      if(same(current,base)&&revision!==null)await pull();else await flush();
      return;
    }
    if(action==='import'&&ready&&canImport&&!conflict){
      if(!confirm('Skopiować obecne notatki, listy i ustawienia gościa na to konto, zastępując nowy profil?'))return;
      canImport=false;
      current=safe(getGuest()); onProfile(current); cache(); draw(); await flush(); return;
    }
    if((action==='remote'||action==='local')&&conflict){
      if(!confirm(action==='remote'?'Zastąpić bieżącą wersję tą zapisaną w chmurze?':'Nadpisać wersję w chmurze bieżącą wersją?'))return;
      const chosen=conflict; conflict=null; revision=chosen.revision; base=revision===null?null:safe(chosen.profile);
      if(action==='remote'){current=safe(chosen.profile);onProfile(current);}
      cache();draw();await flush();return;
    }
    if(action==='logout'){
      const id=user.id;
      if(ready&&(!same(current,base)||revision===null)){
        await flush();
        if(!same(current,base)||conflict){notify('Najpierw zsynchronizuj zmiany albo pobierz ich kopię. Wylogowanie wstrzymane.');return;}
      }
      const result=await client.auth.signOut({scope:'local'});
      if(result.error){notify('Nie udało się wylogować.');return;}
      window.google?.accounts?.id?.disableAutoSelect();
      sessionStorage.removeItem(cacheKey(id)); dialog.close();
    }
  });
  button.addEventListener('click',()=>{dialog.showModal();draw();});
  dialog.addEventListener('close',()=>{++googleGeneration;});
  dialog.querySelector('#account-close').addEventListener('click',()=>dialog.close());
  client.auth.onAuthStateChange((event,session)=>{
    setTimeout(()=>{
      const next=session?.user??null;
      if (initializing) {
        initializing = false;
        button.disabled = false;
        void enter(next);
      } else if (next?.id !== user?.id) {
        void enter(next);
      }
    },0);
  });
  window.addEventListener('online',()=>{if(user&&!ready)void enter(user);else void pull();});
  window.addEventListener('focus',()=>{if(user&&ready&&!document.activeElement?.matches('input,textarea,select'))void pull();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&user&&ready&&!same(current,base))void flush();});
  window.addEventListener('beforeunload',event=>{
    if(user&&ready&&!same(current,base)){event.preventDefault();event.returnValue='';}
  });
  button.disabled = true;
  button.textContent = 'Sprawdzam konto…';
  onStatus('Sprawdzam zapisane logowanie…');
  // Do not invite another login while the SDK is restoring its session.
  draw();
  return { get signedIn(){return !!user;}, get loading(){return loading;}, persist, status:()=>lastStatus };
}
