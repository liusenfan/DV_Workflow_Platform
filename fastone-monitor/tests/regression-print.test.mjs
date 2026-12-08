import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
const context=vm.createContext({});vm.runInContext(readFileSync(new URL('../intranet/regression-print.js',import.meta.url),'utf8'),context);
const rows=[{id:'1',name:'fail_ts',env:'bach_dv',module:'ts',status:'FAIL',dv:'old-dv',rtl:'old-rtl',seeds:{gseed:'1',sseed:'2'},diagnosis:{analysis:{finding:'canonical <script>alert(1)</script>'}},reproduction:{command:'cgen sim fail_ts gseed=1 sseed=2',source:'snapshot'}},{id:'2',name:'pass_ts',env:'bach_dv',module:'ts',status:'PASS'},{id:'3',name:'fail_lsu',env:'rvcore_dv',module:'lsu',status:'FAIL'},{id:'4',name:'unknown',env:'bach_dv',module:'ts',status:'UNRESOLVED'}];
const data={job:'123',rows,finished:true,result:'FAIL',resultVersion:'one-source',exact:true};
test('category and module filters apply to every printed detail',()=>{
 const m=context.regressionPrintModel(data,'FAIL','bach_dv / ts'),html=context.regressionPrintHtml(data,m);
 assert.equal(m.rows.length,1);assert.equal(m.counts.FAIL,1);assert.equal(m.groups.length,1);
 assert.ok(html.includes('cgen sim fail_ts gseed=1 sseed=2'));assert.ok(html.includes('old-dv'));assert.ok(html.includes('old-rtl'));
 assert.ok(!html.includes('pass_ts'));assert.ok(!html.includes('fail_lsu'));assert.ok(!html.includes('<script>'));
 assert.ok(html.includes('&lt;script&gt;'));assert.ok(html.includes('one-source'));
});
test('full snapshot keeps each instance and distinguishes missing evidence',()=>{
 const m=context.regressionPrintModel(data),html=context.regressionPrintHtml(data,m);assert.equal(m.rows.length,4);assert.equal(m.counts.UNKNOWN,1);
 assert.equal(m.groups.reduce((n,g)=>n+g.rows.length,0),4);assert.ok(html.includes('Case 分布'));assert.ok(html.includes('pass_ts'));
 const empty=context.regressionPrintHtml(data,context.regressionPrintModel(data,'PASS','rvcore_dv / lsu'));assert.ok(empty.includes('没有符合'));
});
test('standalone HTML contains only filtered evidence and no runtime dependencies',()=>{
 const css=readFileSync(new URL('../intranet/regression-print.css',import.meta.url),'utf8');
 const document=context.regressionExportDocument({...data,job:'123<script>'},context.regressionPrintModel(data,'FAIL','bach_dv / ts'),css);
 assert.ok(document.startsWith('<!doctype html>'));assert.ok(document.includes('<meta charset="utf-8">'));
 assert.ok(document.includes(css));assert.ok(document.includes('default-src \'none\''));
 assert.ok(document.includes('cgen sim fail_ts gseed=1 sseed=2'));assert.ok(document.includes('old-dv'));
 assert.ok(!document.includes('pass_ts'));assert.ok(!document.includes('fail_lsu'));
 assert.ok(!/<script|<iframe|<link|<img|window\.print|https?:\/\//i.test(document));
 assert.ok(document.includes('123&#60;script&#62;'));
});
test('export index resolves every filtered execution to its own detail or result row',()=>{
 const repeated={...rows[0],name:'same_<case>',id:'legacy-shared-id'};
 const snapshot={...data,rows:[{...repeated,seeds:{gseed:'11',sseed:'21'}},{...repeated,seeds:{gseed:'12',sseed:'22'}},{...repeated,env:'rvcore_dv',module:'lsu',seeds:{gseed:'13',sseed:'23'}},rows[1],rows[3]]};
 for(const mode of ['ALL','FAIL','PASS','UNKNOWN']){
  for(const module of ['ALL','bach_dv / ts','rvcore_dv / lsu']){
   const model=context.regressionPrintModel(snapshot,mode,module),html=context.regressionExportDocument(snapshot,model,''),index=html.match(/<aside[\s\S]*?<\/aside>/)[0];
   const links=[...index.matchAll(/href="#(rp-case-[^"]+)"/g)].map(m=>m[1]);
   assert.equal(links.length,model.rows.length);assert.equal(new Set(links).size,links.length);
   const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);assert.equal(new Set(ids).size,ids.length);
   for(const match of index.matchAll(/href="#([^"]+)"/g))assert.ok(ids.includes(match[1]),'broken index target '+match[1]);
   const ordered=model.groups.flatMap(g=>g.rows);
   for(const [i,anchor] of links.entries()){
    const target=html.match(new RegExp('<(article|tr)[^>]*id="'+anchor+'"[^>]*>([\\s\\S]*?)</\\1>'));
    assert.ok(target);assert.equal(target[1],ordered[i].status==='FAIL'||mode!=='ALL'?'article':'tr');
    assert.ok(target[2].includes(ordered[i].name.replace('<','&lt;').replace('>','&gt;')));
    if(ordered[i].seeds)assert.ok(target[2].includes(ordered[i].seeds.gseed));
   }
   if(!model.rows.length)assert.ok(index.includes('当前筛选没有 Case'));
   if(mode==='FAIL'&&module==='bach_dv / ts'){assert.ok(index.includes('gseed 11'));assert.ok(index.includes('gseed 12'));assert.ok(!index.includes('gseed 13'));assert.ok(!index.includes('pass_ts'))}
  }
 }
});
