// Materialize only trusted, repository-owned frozen measurement sources into a
// separate checkout. Never runs source supplied by a user replay or network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {gunzipSync}=require('node:zlib'),{createHash}=require('node:crypto');
const [suite,directory]=process.argv.slice(2);
assert(['campaign','eris'].includes(suite)&&directory,'Usage: restore-measurement.js campaign|eris SEPARATE_CHECKOUT');
const root=path.resolve(__dirname,'../..'),target=fs.realpathSync(directory),archive=path.join(root,'docs/qa',suite);
assert(target!==root&&!target.startsWith(root+path.sep),'Use a separate checkout, never the active workspace');
assert(fs.existsSync(path.join(target,'package.json')),'Target must already contain a checkout of this project');
const manifest=JSON.parse(fs.readFileSync(path.join(archive,'manifest.json'))),bundle=JSON.parse(gunzipSync(fs.readFileSync(path.join(archive,'source.json.gz'))));
assert.deepEqual(bundle.identity,manifest.identity);
assert.deepEqual(Object.keys(bundle.files).sort(),Object.keys(manifest.identity).sort());
const checked=[];
for(const [file,source]of Object.entries(bundle.files)){
 assert(/^(shared|server|scripts|public\/maps)\/[a-zA-Z0-9_./-]+$/.test(file)&&!file.split('/').includes('..'));
 assert.equal(createHash('sha256').update(source).digest('hex'),manifest.identity[file],'Frozen digest differs: '+file);
 const dest=path.resolve(target,file),ancestor=path.dirname(dest);fs.mkdirSync(ancestor,{recursive:true});
 assert(fs.realpathSync(ancestor).startsWith(target+path.sep),'Refusing a symlink escaping the target checkout');
 if(fs.existsSync(dest))assert(!fs.lstatSync(dest).isSymbolicLink(),'Refusing a file symlink');
 checked.push([dest,source]);
}
const output=path.join(target,'server/test/evidence','reproduced-'+suite);
assert(!fs.existsSync(output),'Use a new checkout/output directory; do not overwrite a previous experiment');
for(const [dest,source]of checked)fs.writeFileSync(dest,source);
fs.mkdirSync(path.join(output,'rows'),{recursive:true});
for(const file of ['manifest.json','source.json.gz'])fs.copyFileSync(path.join(archive,file),path.join(output,file));
console.log(JSON.stringify({suite,target,files:checked.length,output,command:'node scripts/campaign/measure-'+(suite==='campaign'?'acceptance':'eris')+'.js run server/test/evidence/reproduced-'+suite+' 2',note:'Run from the separate checkout after npm ci. Original seeds and source; wall-clock times and attempt UUIDs are not expected to match.'},null,2));
