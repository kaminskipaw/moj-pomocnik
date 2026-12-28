import assert from 'node:assert/strict';
import { formatProfileText } from '../profile-export.js';
const text = formatProfileText({name:'Paweł',tomorrowNote:'Próba\nŻółć',lists:[{title:'Trening',items:[{text:'Buty',done:true},{text:'Bidon',done:false}],reminder:{title:'Pakuj',due:'2026-12-29T19:00',target:'Dom'}}],favorites:['nba-lal'],quote:{current:{text:'Dzień dobry'}},hideQuotes:false,hideStep:true},id=>id==='nba-lal'?'Los Angeles Lakers':id,new Date('2026-12-28T12:00:00Z'));
assert.match(text,/Paweł/);assert.match(text,/Próba\nŻółć/);assert.match(text,/\[x\] Buty/);assert.match(text,/\[ \] Bidon/);assert.match(text,/2026-12-29 19:00/);assert.match(text,/Los Angeles Lakers/);assert.doesNotMatch(text,/\{"name":/);assert.match(formatProfileText({}),/Brak notatki/);
console.log('PASS: Polish characters, notes, tasks, reminders, favorites and empty profile in readable text');
