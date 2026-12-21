// Reconstruct the frozen pre-U07 UI without relying on a previous /tmp checkout.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {gunzipSync}=require('node:zlib'),{createHash}=require('node:crypto');
module.exports=function(){
 const project=path.resolve(__dirname,'../..'),destination=path.join(os.tmpdir(),'gg-u07-baseline');
 const saved=JSON.parse(gunzipSync(fs.readFileSync(path.join(project,'docs/design/U07/before-source.json.gz'))));
 for(const [file,sha] of Object.entries(saved.dependencies))if(createHash('sha256').update(fs.readFileSync(path.join(project,file))).digest('hex')!==sha)throw Error('Baseline dependency changed: '+file);
 for(const dir of ['public','shared','server','scripts'])fs.cpSync(path.join(project,dir),path.join(destination,dir),{recursive:true,filter:p=>!p.split(path.sep).includes('.data')&&!p.endsWith('.orig')});
 for(const file of ['package.json','package-lock.json','docs/design/U01/fixture-data.js','docs/baselines/B01/capture.json']){const target=path.join(destination,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(project,file),target);}
 for(const [file,text] of Object.entries(saved.files)){const target=path.join(destination,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text);}
 const modules=path.join(destination,'node_modules');if(!fs.existsSync(modules))fs.symlinkSync(path.join(project,'node_modules'),modules,'dir');
 return destination;
};
if(require.main===module)console.log(module.exports());
