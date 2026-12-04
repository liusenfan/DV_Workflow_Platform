import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
const assets={};
for(const name of ['index.html','app.js','style.css','account.css','account.js','login.html','members.html'])
  assets[name]=readFileSync('ui/'+name,'utf8');
// The intranet deployment uses server-side personal agents, not a Windows archive.
mkdirSync('dist/server',{recursive:true});
writeFileSync('dist/server/index.js','const assets='+JSON.stringify(assets)+';\n'+readFileSync('worker/access.js','utf8'));
// Hosting configuration is deployment-specific and is not included.
