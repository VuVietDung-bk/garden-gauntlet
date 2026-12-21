/* Original Garden Gauntlet illustrations. Coordinates in a 96×96 square.
 * No faces/eyes. Directional plant illustrations face EAST before rotation.
 * Edit these vectors, then run `node scripts/build-art.js`.
 */
'use strict';
const C={ink:'#294537',leaf:'#769653',light:'#b6c786',dark:'#476d47',gold:'#d8ae51',cream:'#f5e7b8',brown:'#a77d54',clay:'#bc7255',blue:'#8db9bb',violet:'#a693ad'};
const path=(d,fill=C.leaf,extra='')=>`<path d="${d}" fill="${fill}" ${extra}/>`;
const ellipse=(cx,cy,rx,ry,fill,extra='')=>`<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" ${extra}/>`;
const circle=(cx,cy,r,fill,extra='')=>`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" ${extra}/>`;
const line=d=>path(d,'none');
const base=()=>ellipse(46,83,28,5,'#526b45','opacity=".13" stroke="none"');
const leaves=(x=45,y=80)=>path(`M${x} ${y}C${x-22} ${y+4} ${x-32} ${y-8} ${x-30} ${y-17}C${x-14} ${y-20} ${x-4} ${y-9} ${x} ${y}Z`,C.leaf)+path(`M${x} ${y}C${x+8} ${y-17} ${x+26} ${y-20} ${x+34} ${y-14}C${x+28} ${y+1} ${x+10} ${y+3} ${x} ${y}Z`,C.dark)+line(`M${x-25} ${y-11}L${x} ${y}L${x+25} ${y-10}`);
const stem=()=>path('M42 77C49 64 44 53 42 42L52 42C59 57 54 70 51 79Z',C.dark);
const flower=(x,y,r=18)=>{
 let petals='';for(let a=0;a<8;a++)petals+=ellipse(x,y-r*.94,r*.43,r*.69,C.gold,`transform="rotate(${a*45} ${x} ${y})"`);
 return petals+circle(x,y,r*.65,C.brown)+path(`M${x-r*.35} ${y-r*.15}l${r*.5} ${r*.5}M${x-r*.15} ${y-r*.4}l${r*.5} ${r*.5}M${x-r*.35} ${y+r*.2}l${r*.5} ${-r*.5}M${x-r*.1} ${y+r*.4}l${r*.5} ${-r*.5}`,'none','opacity=".4" stroke-width="1.3"');
};
const puff=(cap=C.violet)=>base()+path('M35 61L32 80Q48 88 63 80L59 60Z',C.cream)+path('M13 55C17 29 31 17 48 18C68 18 82 36 84 55Q51 70 13 55Z',cap)+path('M24 48C34 40 63 39 75 49Q52 58 24 48Z',C.cream)+path('M27 34Q33 27 40 27','none','stroke="#f3ead7" stroke-width="5" opacity=".65"');
const pea=(head=C.leaf)=>base()+leaves()+stem()+path('M41 54C23 56 18 40 23 27C28 12 51 13 60 26L72 27L77 46L60 46Q54 55 41 54Z',head)+ellipse(74,36,10,13,C.dark)+ellipse(77,36,4,7,C.ink)+path('M30 26Q38 20 46 23','none','stroke="#d4dfb4" stroke-width="5"');
const nut=(tall=false)=>base()+path(tall?'M23 78L24 26C24 10 65 8 70 25L74 77Q51 91 23 78Z':'M16 69C13 44 23 23 46 20C72 17 85 43 80 68C76 90 22 91 16 69Z',C.brown)+path(tall?'M35 22L33 72M48 17L47 81M61 22L64 74':'M33 31Q22 51 30 73M59 28L53 46L60 56L52 76','none','stroke="#735c42"')+path(tall?'M31 30L31 53':'M26 40Q26 32 32 30','none','stroke="#d7b886" stroke-width="5"');
const plants={
 pea:pea(),
 sunbud:base()+leaves()+path('M44 81L43 47H51L53 81Z',C.dark)+flower(47,34,22),
 wallnut:nut(),
 potato:base()+path('M12 75Q15 48 38 45Q58 36 77 60L81 76Q48 90 12 75Z',C.brown)+path('M38 45L37 34L45 30L49 44',C.cream)+circle(40,25,9,C.clay)+line('M22 66l6 -4m26 7l7 -4m7 9l4 -3'),
 snow:pea(C.blue)+path('M26 18L22 9L35 13L40 4L45 16L57 13L54 24Z',C.cream)+path('M65 18L77 12L82 23L92 26L86 36L91 47L78 52L69 44L61 43Z','#bdd9d4')+ellipse(80,34,7,10,'#638e91')+line('M76 27L84 40M84 27L76 40'),
 chomper:base()+leaves()+stem()+path('M43 54C23 55 14 38 20 21Q33 6 51 16L72 9L80 18L55 35L83 43L75 54L52 44Q53 51 43 54Z',C.violet)+path('M54 20L56 28L65 22L66 15M58 42L64 48L66 40M37 32L48 34',C.cream),
 repeater:base()+leaves()+stem()+path('M20 34C20 14 47 9 61 23L72 18L83 23L83 40L60 44Q37 65 23 49Z',C.dark)+path('M63 38L76 35L86 41L85 57L64 59L55 50Z',C.leaf)+ellipse(81,30,9,12,C.leaf)+ellipse(83,30,4,7,C.ink)+ellipse(83,48,9,12,C.dark)+ellipse(85,48,4,7,C.ink)+path('M27 25Q37 18 46 21','none','stroke="#c1ce9c" stroke-width="5"'),
 puff:puff(),
 torch:base()+path('M25 78L22 43Q47 35 70 43L68 79Q47 88 25 78Z',C.brown)+ellipse(46,43,24,9,C.cream)+ellipse(46,43,14,4,'#6a583d')+path('M31 44C15 29 44 22 36 7C60 13 51 24 64 20C80 34 63 48 49 48Z',C.clay)+path('M40 43C32 32 50 28 48 18C63 31 59 39 52 46Z',C.gold)+line('M30 55L34 70M56 53L52 66L58 76'),
 tallnut:nut(true),
 magshroom:puff('#a69ab0')+path('M35 44L35 29Q35 17 48 17Q61 17 61 29V44H51V29Q48 25 45 29V44Z',C.clay)+path('M35 37H45V45H35ZM51 37H61V45H51Z',C.cream),
 twinsun:base()+leaves()+path('M44 79L44 51L29 36M49 78L53 50L66 38','none','stroke-width="7"')+flower(29,30,17)+flower(66,30,17),
 goldmag:base()+leaves()+path('M24 60L20 30L33 25L40 55Q47 67 56 55L63 25L77 30L70 61Q47 88 24 60Z',C.gold)+path('M20 29L32 25L35 39L23 43ZM63 25L77 29L74 43L60 39Z',C.cream)+circle(48,27,15,C.gold)+circle(48,27,7,C.cream)+line('M48 6V2M27 12L23 8M69 12L73 8'),
 cattail:base()+leaves()+path('M34 79L33 19L45 7L55 19L52 81Z',C.leaf)+path('M33 29H54M34 48H53M34 66H52','none','stroke-width="4"')+path('M54 37Q72 21 81 27Q80 42 55 44Z',C.dark)+path('M33 52Q10 33 9 46Q14 61 34 60Z',C.light)+path('M35 18L44 9L52 18Z',C.cream),
 bramble:base()+path('M13 64L7 52L24 55L22 36L37 47L45 23L55 47L70 35L67 56L88 53L77 66L83 78L59 75L48 87L35 76L14 80L21 67Z',C.dark)+path('M20 63L73 65M45 42L46 78','none','stroke="#b1c18c" stroke-width="5"')+circle(44,62,8,C.brown),
 cactus:base()+path('M14 77Q12 57 22 51L29 71L38 51L48 72L64 54L80 71L78 83L19 83Z',C.dark)+path('M28 64Q17 33 39 17Q45 43 72 37L83 31Q85 54 61 63Q40 73 28 64Z',C.gold)+path('M39 17L41 10L49 13L47 24Z',C.brown)+path('M34 36Q38 55 67 49','none','stroke="#f7df88" stroke-width="6"')+ellipse(79,36,7,9,C.dark),
 goopea:pea('#8b9b67')+path('M61 23Q78 17 86 27L87 47L81 55Q75 55 77 45L72 43Q66 59 62 47Z',C.violet)+ellipse(83,34,5,8,'#5f5374')+path('M18 62C12 72 15 77 20 77C27 77 28 70 18 62Z',C.violet)+path('M63 62C57 72 59 77 65 77C71 77 72 72 63 62Z',C.violet),
 witch:base()+leaves()+path('M45 80L40 45H51L54 80Z',C.brown)+path('M18 48L38 38L45 6L58 31L76 37L82 47Q53 63 18 48Z',C.violet)+path('M37 34L59 29L63 37L35 42Z',C.gold)+path('M70 12L72 5L75 12L83 14L76 17L74 24L71 17L64 16Z',C.gold)+path('M21 63L26 55L30 64L39 67L30 70L27 79L24 71L17 68Z',C.cream),
 chard:base()+path('M44 82C16 72 5 52 14 27C25 11 38 18 44 30C48 3 74 8 81 27C92 54 67 76 44 82Z',C.leaf)+path('M44 80Q48 52 60 22M46 65L26 39M49 54L73 37M46 73L24 56','none','stroke="#d2c992" stroke-width="5"')+path('M32 88L46 75L55 81L47 92Z',C.cream),
 thyme:base()+path('M22 75Q12 54 28 32Q47 13 68 29Q87 46 70 65Q53 82 38 64Q26 51 40 41Q52 34 58 46','none','stroke="#6e8c6e" stroke-width="6"')+path('M68 21L76 33L60 34Z',C.dark)+path('M30 70L58 45','none','stroke-width="4"')+ellipse(35,63,8,4,C.leaf,'transform="rotate(-35 35 63)"')+ellipse(45,56,8,4,C.leaf,'transform="rotate(40 45 56)"')+ellipse(55,75,7,4,C.violet)+circle(74,72,4,C.gold)
};
const bottle=(fill)=>path('M37 17V31L24 48L23 76Q46 88 72 76V48L58 31V17Z',C.cream)+path('M27 54H68V74Q48 83 27 74Z',fill)+path('M34 12H61V24H34Z',C.brown);
const items={
 antidote:base()+bottle('#9eae72')+path('M37 62Q44 40 61 47Q64 65 37 67Z',C.dark)+line('M37 67L56 51'),
 heal:base()+path('M20 44C21 25 73 24 77 45C82 65 58 85 48 85C36 83 14 65 20 44Z',C.clay)+path('M24 30L40 33L49 15L55 33L73 25L64 44L46 39L31 45Z',C.dark)+path('M46 51V70M37 60H56','none','stroke="#f6e8bd" stroke-width="6"')+path('M29 49Q25 56 30 61','none','stroke="#e8aa81" stroke-width="5"'),
 blindbox:base()+path('M19 30L47 18L77 31V74L48 86L19 72Z',C.brown)+path('M19 30L48 43L77 31M48 43V86','none')+path('M36 23L65 36V54L55 59V41L27 28Z',C.cream)+path('M28 48Q36 44 39 50Q40 55 34 58V63M34 70V71','none','stroke="#f8edcb" stroke-width="4"'),
 aegis:base()+path('M48 9Q65 23 80 25L75 58Q67 76 48 86Q28 74 21 58L17 25Q35 23 48 9Z',C.dark)+path('M48 21L68 31L64 55L48 72L32 55L28 31Z',C.light)+path('M48 61L43 40Q48 27 59 29Q66 43 48 61Z',C.cream)+line('M48 61L54 38'),
 swap:base()+path('M21 37Q38 19 60 24L72 19L76 33L63 42L57 36Q42 31 29 46Z',C.gold)+circle(33,36,6,C.cream)+path('M11 58Q24 77 52 74L55 64L66 77L54 89V81Q24 84 11 65Z',C.leaf)+path('M84 53Q73 33 48 37V46L35 33L49 21V30Q75 27 86 45Z',C.blue),
 mine:base()+path('M34 60L30 78Q48 87 64 78L59 60Z',C.cream)+path('M13 56Q16 23 47 23Q76 24 83 56Q46 74 13 56Z',C.violet)+path('M28 54L47 35L66 54L47 66Z',C.brown)+path('M48 23Q46 12 61 10','none','stroke-width="4"')+path('M64 9L68 2M67 14L76 14M61 5L60 1','none','stroke="#bd754f"')+circle(47,52,6,C.gold),
 rocket:base()+path('M26 66Q26 33 68 12Q84 52 48 73Z',C.cream)+path('M55 20L68 12L72 33Z',C.clay)+path('M28 49L13 54L12 75L29 67ZM47 70L49 85L68 78L66 60Z',C.dark)+path('M25 72L17 88L35 79Z',C.gold)+path('M34 54L51 36','none','stroke="#7e9b7c" stroke-width="5"'),
 gamble:base()+path('M17 29L53 16L80 35V73L45 86L17 66Z',C.cream)+path('M17 29L45 46L80 35M45 46V86','none')+path('M28 49L36 56L37 69','none','stroke="#456946" stroke-width="4"')+circle(51,30,3,C.ink)+circle(59,52,3,C.ink)+circle(68,63,3,C.ink)+path('M66 8L71 14L83 3','none','stroke="#466e4d" stroke-width="4"')
};
const bots={
 sprout:base()+path('M28 60L32 83Q48 92 64 83L70 60Z',C.brown)+path('M24 57H74V66H24Z',C.cream)+path('M48 56L46 29','none','stroke-width="5"')+path('M45 41Q14 40 18 18Q43 12 46 36Z',C.leaf)+path('M47 35Q55 6 77 10Q85 33 47 41Z',C.dark)+line('M26 25L46 40L69 18'),
 cap:puff('#b39a9a')+path('M14 56L25 68L19 76L9 61Z',C.gold)+path('M75 58L83 68L77 80L65 65Z',C.gold)+path('M29 33Q40 21 60 28','none','stroke="#e4cda6" stroke-width="6"'),
 reed:base()+path('M26 81L25 29L36 13L45 29L44 81Z',C.leaf)+path('M48 81L47 15L59 5L70 17L66 81Z',C.dark)+line('M25 41H45M26 62H44M48 32H69M48 54H67M49 72H66')+path('M68 41Q91 20 89 44Q81 55 68 53Z',C.light)+path('M25 55Q4 37 6 59Q14 69 25 67Z',C.light)+path('M21 80L72 80L68 90H26Z',C.brown),
 thorn:base()+path('M23 80L27 55L17 43L30 42L28 26L40 35L48 10L57 36L73 25L70 44L82 43L72 57L75 81Z',C.dark)+path('M32 78L34 54L48 29L62 54L66 78Z',C.leaf)+path('M48 37V79M36 58L48 67L60 57','none','stroke="#c4cd95" stroke-width="4"')+path('M18 78L78 78L72 88H25Z',C.brown)
};
// Interface marks share the same line and limited palette; no system emoji.
const ui={
 sun:flower(48,48,27),
 heart:path('M48 80L16 48C-1 20 30 7 48 29C65 7 97 20 80 48Z',C.clay),
 clover:path('M48 75Q21 90 22 66Q-1 52 19 37Q8 9 34 16Q51 -1 61 20Q88 9 82 37Q101 57 75 65Q63 88 48 75Z',C.leaf)+line('M50 77L47 90M28 36L48 52L69 34M27 65L48 52L70 66'),
 shovel:path('M24 76L61 32L70 41L35 84Z',C.brown)+path('M48 35L69 14L86 30L65 52Z',C.cream)+path('M12 68L25 63L40 78L34 90L22 86Z',C.dark),
 sniper:plants.cactus,
 build:path('M15 77L21 52L43 50L52 27L80 19L85 32L64 46L55 69L32 81Z',C.brown)+path('M22 52L42 67M52 27L65 46','none'),
 bag:path('M20 31H76L83 80Q48 92 13 80Z',C.brown)+path('M32 33V24Q48 7 64 24V33','none','stroke-width="5"')+path('M31 50H65V72H31Z',C.cream),
 dice:items.gamble,
 book:path('M10 20Q31 12 48 24Q65 12 86 20V78Q64 68 48 82Q30 68 10 78Z',C.cream)+line('M48 24V82M20 31L37 33M20 43L37 45M59 33L75 31M59 45L75 43'),
 help:circle(48,48,34,C.cream)+path('M36 33Q38 20 51 25Q68 32 50 46L47 57M47 70V71','none','stroke-width="6"'),
 shield:items.aegis,
 recharge:path('M22 38Q30 14 57 20L73 31M73 15V31H57M74 58Q66 82 39 76L23 65M23 81V65H39','none','stroke-width="5"'),
 direction:path('M16 48L78 48L57 28M78 48L57 68','none','stroke-width="7"')
};
ui.slow=circle(47,44,27,C.cream)+path('M47 25V44L60 52M28 75L16 87M65 75L77 87','none','stroke-width="4"');
ui.root=path('M16 17L80 79M80 17L16 79M48 8V88M8 48H88M24 24L48 16L72 24L80 48L72 72L48 80L24 72L16 48Z','none','stroke-width="3"');
ui.poison=path('M48 9Q12 47 22 70Q47 94 73 70Q84 46 48 9Z',C.violet)+path('M36 45L60 68M39 35L65 60M29 55L45 72','none','stroke="#f3e7ce" stroke-width="4"');
ui.regen=path('M22 76Q10 31 64 16Q85 55 22 76Z',C.leaf)+line('M22 76L58 28')+path('M66 52V81M52 67H81','none','stroke-width="6"');
ui.lucky=ui.clover;
ui.haste=path('M53 6L18 53H43L35 90L80 38H56L68 6Z',C.gold);
ui.shield=items.aegis;
ui.rangeboost=circle(48,48,23,C.cream)+circle(48,48,8,C.leaf)+path('M48 8V32M48 64V88M8 48H32M64 48H88','none','stroke-width="4"');
module.exports={C,plants,items,bots,ui};
