const fs=require('node:fs');
const path=require('node:path');
const D=require('../shared/data');
const art=require('../art/garden');
const root=path.join(__dirname,'..');
const manifest={version:1,style:'Original botanical ink illustrations; no eyes; transparent background',viewBox:[0,0,96,96],sizes:[24,48,128],directionalFacing:'E',assets:[]};
for(const kind of ['plants','items','bots','ui']){
 const dir=path.join(root,'public','art',kind);fs.mkdirSync(dir,{recursive:true});
 for(const [id,body] of Object.entries(art[kind])){
  const def=(kind==='plants'?D.FORTRESSES:kind==='items'?D.SUPPORT_ITEMS:[]).find(d=>d.id===id);
  const name=def?.name||id;
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" width="128" height="128" role="img" aria-label="${name}" fill="none" stroke="${art.C.ink}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><title>${name}</title>${body}</svg>\n`;
  const rel=`art/${kind}/${id}.svg`;fs.writeFileSync(path.join(root,'public',rel),svg);
  manifest.assets.push({kind,id,name,src:'/'+rel,directional:!!def?.directional,bytes:Buffer.byteLength(svg)});
 }
}
for(const [kind,defs] of [['plants',D.FORTRESSES],['items',D.SUPPORT_ITEMS]])for(const def of defs)if(!art[kind][def.id])throw Error('Missing art '+def.id);
fs.writeFileSync(path.join(root,'public/art/manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log('Original garden art: '+manifest.assets.length+' SVGs ('+D.FORTRESSES.length+' plants, '+D.SUPPORT_ITEMS.length+' items, '+Object.keys(art.bots).length+' bot portraits).');
