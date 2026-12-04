const bugCurveStyles = `
.bc-view{--bc-line:#304155;--bc-muted:#a4b4c8;--bc-found:#83c4ff;--bc-closed:#74dfba;color:#e1ebf6;min-width:0;font:inherit}
.bc-view *{box-sizing:border-box}.bc-view h3,.bc-view h4,.bc-view p{margin:0}.bc-view button,.bc-view a{font:inherit}
.bc-stats{display:flex;flex-wrap:wrap;gap:12px 36px;align-items:center;margin:0 0 21px}
.bc-stat{display:grid;gap:4px;min-width:85px}.bc-stat span,.bc-note,.bc-days,.bc-empty{color:var(--bc-muted);font-size:13px}
.bc-stat b{font-size:clamp(23px,3vw,32px);font-variant-numeric:tabular-nums;line-height:1.15}.bc-found{color:var(--bc-found)}.bc-closed{color:var(--bc-closed)}
.bc-trend{background:#0e1927;border:1px solid var(--bc-line);border-radius:12px;overflow:hidden}
.bc-heading,.bc-listhead{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:9px 22px}
.bc-heading{padding:17px 20px 0}.bc-heading h3,.bc-listhead h3{font-size:16px}.bc-legend{display:flex;gap:18px;font-size:13px}
.bc-legend span:before{content:"";display:inline-block;width:19px;vertical-align:middle;margin-right:6px;border-top:2px solid currentColor}
.bc-legend .bc-closed:before{border-top-style:dashed}.bc-plotrow{display:grid;grid-template-columns:minmax(0,1fr) 240px;gap:12px;padding:12px}
.bc-plot{min-width:0;align-self:center;cursor:crosshair;touch-action:pan-y;border-radius:5px}.bc-plot:focus-visible,.bc-view :is(a,button):focus-visible{outline:2px solid var(--bc-found);outline-offset:2px}
.bc-plot svg{display:block;width:100%;height:auto;min-height:155px;overflow:visible;stroke:none}.bc-plot svg text{font:12px system-ui,sans-serif;fill:#aabbd0;stroke:none}
.bc-inspect{align-self:stretch;padding:12px 14px;background:#162537;border-radius:8px;min-width:0}.bc-inspect h4{font-size:14px;font-variant-numeric:tabular-nums}
.bc-inspect p{font-size:13px;margin:5px 0 8px;color:#b9c9dc}.bc-dist{display:grid;gap:3px;max-height:130px;overflow-y:auto;font-size:12px}
.bc-dist div{display:flex;justify-content:space-between;gap:8px}.bc-dist strong{overflow-wrap:anywhere}.bc-dist span{color:#c0d0df;white-space:nowrap}
.bc-dist .bc-mod{flex-wrap:wrap;gap:3px 9px;padding:5px 0;border-top:1px solid #2b3b4e}.bc-mod small{flex-basis:100%;color:#b5c7d8}
.bc-note{padding:0 18px 12px}.bc-listhead{margin:24px 0 11px}.bc-listhead h3 span{font-size:13px;color:var(--bc-muted);font-weight:400;margin-left:10px}
.bc-view button{background:#182a3d;border:1px solid #40566e;border-radius:6px;color:#deebf7;padding:5px 11px;cursor:pointer}
.bc-filters{display:flex;align-items:flex-end;flex-wrap:wrap;gap:10px 14px;margin:0 0 12px}
.bc-filters label{display:grid;gap:4px;color:var(--bc-muted);font-size:12px}
.bc-filters :is(input,select){min-height:33px;padding:5px 8px;border:1px solid var(--bc-line);border-radius:5px;background:var(--bc-plot,#0e1927);color:inherit;font:inherit}
.bc-filters input{width:155px}.bc-filters select{min-width:115px;max-width:220px}
.bc-scroll{overflow-x:auto}.bc-view table{border-collapse:collapse;text-align:left;width:100%;font-size:14px}.bc-view th,.bc-view td{padding:9px 12px;border-bottom:1px solid var(--bc-line);vertical-align:top}
.bc-view th{color:var(--bc-muted);font-weight:500;font-size:12px;white-space:nowrap}.bc-view tr td:first-child{white-space:nowrap}
.bc-view td a{color:var(--bc-found);text-decoration:underline;text-underline-offset:3px}.bc-view td small{display:block;color:var(--bc-muted)}
.bc-issue{min-width:9em;width:28%;overflow-wrap:anywhere}.bc-issue details{max-width:65ch}.bc-issue summary{cursor:pointer;color:var(--bc-found);white-space:nowrap}.bc-issue p{margin-top:7px;white-space:pre-wrap;line-height:1.55}.bc-empty{padding:12px}.bc-day{white-space:nowrap;font-variant-numeric:tabular-nums}.bc-duration{white-space:nowrap;font-variant-numeric:tabular-nums}.bc-status{white-space:nowrap}
@media(max-width:870px){.bc-plotrow{grid-template-columns:minmax(0,1fr)}.bc-inspect{margin:0 4px}.bc-dist{grid-template-columns:repeat(auto-fit,minmax(150px,1fr));column-gap:18px}}
@media(max-width:500px){.bc-stats{gap:12px 16px}.bc-heading{padding:12px 12px 0}.bc-plotrow{padding:8px}.bc-plot svg{min-height:125px}.bc-plot svg text{font-size:24px}.bc-view td,.bc-view th{padding:8px}}
`;

function filterBugCurve(data,moduleName,filters={}){
  const {status='',creator='',start='',end='',eventDay=''}=filters;
  const validDate=value=>!value||/^\d{4}-\d{2}-\d{2}$/.test(value)&&
    Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  if(!validDate(start)||!validDate(end))throw Error('请输入有效的提交日期。');
  if(start&&end&&start>end)throw Error('起始日期不能晚于结束日期。');
  const modules=data.modules.filter(m=>!moduleName||m.name===moduleName);
  const dayIndex=data.days.indexOf(eventDay),events=new Set();
  if(eventDay)for(const m of modules){
    const p=m.points[dayIndex];
    if(p)for(const key of ['foundIds','closedIds','reopenedIds'])for(const id of p[key])events.add(id);
  }
  const bugs=Object.fromEntries(Object.entries(data.bugs).filter(([id,b])=>
    (!moduleName||b.module===moduleName)&&(!status||b.status===status)&&
    (!creator||b.creator===creator)&&(!start||b.created>=start)&&(!end||b.created<=end)&&
    (!eventDay||events.has(id))));
  return {...data,bugs,modules:modules.map(m=>{
    let found=0,closed=0,reopened=0;
    return {...m,points:m.points.map(p=>{
      const foundIds=p.foundIds.filter(id=>Object.hasOwn(bugs,id));
      const closedIds=p.closedIds.filter(id=>Object.hasOwn(bugs,id));
      const reopenedIds=p.reopenedIds.filter(id=>Object.hasOwn(bugs,id));
      found+=foundIds.length;closed+=closedIds.length;reopened+=reopenedIds.length;
      return {found,closed,reopened,open:found+reopened-closed,foundIds,closedIds,reopenedIds};
    })};
  })};
}

// Also serialized with each standalone HTML report. Keep its dependencies inside the function.
function renderBugCurve(container, data, moduleName, detailBase, options={}) {
  const modules = data.modules.filter(m => !moduleName || m.name === moduleName);
  const days = data.days;
  const el = (tag, parent, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = String(text);
    parent.append(node);
    return node;
  };
  container.replaceChildren();
  const view = el('div', container, 'bc-view');
  let filterForm;
  if(options.onFilter){
    filterForm=el('form',view,'bc-filters');
    const values=options.filters||{};
    function field(label,name,type,choices){
      const wrap=el('label',filterForm,'',label);
      const control=el(choices?'select':'input',wrap);control.name=name;
      if(choices)for(const [value,text] of choices){const option=el('option',control,'',text);option.value=value}
      else control.type=type;
      control.value=values[name]||'';return control;
    }
    field('状态','status','',[['','全部状态'],['open','未关闭'],['closed','已关闭']]);
    field('创建人','creator','',[['','全部创建人'],...(options.creators||[]).map(s=>[s,s])]);
    const from=field('提交日期 · 起始','start','date'),to=field('结束','end','date');
    const apply=el('button',filterForm,'','筛选');apply.type='submit';
    const clear=el('button',filterForm,'','清空');clear.type='button';clear.onclick=()=>options.onFilter({});
    const validate=()=>to.setCustomValidity(from.value&&to.value&&from.value>to.value?'起始日期不能晚于结束日期。':'');
    filterForm.oninput=validate;
    filterForm.onsubmit=e=>{
      e.preventDefault();validate();if(!filterForm.reportValidity())return;
      options.onFilter(Object.fromEntries(new FormData(filterForm)));
    };
  }
  if (!modules.length || !days.length) {
    el('p', view, 'bc-empty', '当前范围暂无可绘制的 Bug 事件。');
    return;
  }
  const totals = days.map((_, i) => modules.reduce((sum, m) => {
    const point = m.points[i];
    sum.found += point.found;
    sum.closed += point.closed;
    sum.open += point.open;
    return sum;
  }, {found:0, closed:0, open:0}));
  const last = totals.at(-1);
  const stats = el('div', view, 'bc-stats');
  for (const [label, value, cls] of [['累计发现', last.found, 'bc-found'], ['累计关闭次数', last.closed, 'bc-closed'], ['当前未关闭', last.open, '']]) {
    const stat = el('div', stats, 'bc-stat');
    el('span', stat, '', label);
    el('b', stat, cls, value);
  }
  const trend = el('section', view, 'bc-trend');
  const heading = el('div', trend, 'bc-heading');
  el('h3', heading, '', '每日累计趋势');
  const legend = el('div', heading, 'bc-legend');
  el('span', legend, 'bc-found', '发现');
  el('span', legend, 'bc-closed', '关闭');
  const row = el('div', trend, 'bc-plotrow');
  const plot = el('div', row, 'bc-plot');
  plot.tabIndex = 0;
  plot.setAttribute('role', 'slider');
  plot.setAttribute('aria-label', '查看日期。使用左右方向键查看每日数量，回车查看当日 Bug');
  plot.setAttribute('aria-valuemin', '1');
  plot.setAttribute('aria-valuemax', String(days.length));
  const side = el('aside', row, 'bc-inspect');
  const dateHeading = el('h4', side);
  const summary = el('p', side);
  const dist = el('div', side, 'bc-dist');
  el('p', trend, 'bc-note', '北京时间 · 悬停查看模块和数量，点击日期查看当天有变动的 Bug。重开后再次关闭计入关闭次数。');
  const svgNode = (tag, parent, attrs, text) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k,v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    if (text !== undefined) n.textContent = text;
    parent.append(n);
    return n;
  };
  const svg = svgNode('svg', plot, {viewBox:'0 0 720 220','aria-hidden':'true'});
  const left=46, right=692, bottom=177, top=16;
  const step = Math.max(1, Math.ceil(Math.max(last.found, last.closed) / 4));
  const x = i => days.length===1 ? (left+right)/2 : left + i*(right-left)/(days.length-1);
  const y = count => bottom-count*(bottom-top)/(step*4);
  for (let tick=0; tick<=4; ++tick) {
    const height = y(tick*step);
    svgNode('line', svg, {x1:left, x2:right, y1:height, y2:height, stroke:'var(--bc-grid, #2a394b)'});
    svgNode('text', svg, {x:left-10,y:height+4,'text-anchor':'end'}, tick*step);
  }
  const labelCount = Math.min(6,days.length);
  for (let n=0;n<labelCount;n++) {
    const i = labelCount===1 ? 0 : Math.round(n*(days.length-1)/(labelCount-1));
    svgNode('text',svg,{x:x(i),y:205,'text-anchor':'middle'},days[i].slice(5));
  }
  const guide = svgNode('line', svg, {y1:top, y2:bottom, stroke:'var(--bc-guide, #95a9bf)','stroke-dasharray':'2 4'});
  const dots = [];
  for (const key of ['found','closed']) {
    const color = 'var(--bc-' + key + ')';
    svgNode('polyline', svg, {points:totals.map((p,i) => x(i)+','+y(p[key])).join(' '), fill:'none', stroke:color,
      'stroke-width':key==='found'?2.8:2, 'stroke-dasharray':key==='closed'?'6 4':'none'});
    for (let i=0;i<days.length;i++) {
      if (i===days.length-1 || totals[i][key] !== (totals[i-1]?.[key]||0)) {
        svgNode('circle', svg, {cx:x(i),cy:y(totals[i][key]),r:2.7,fill:color});
      }
    }
    dots.push([key,svgNode('circle', svg, {r:key==='found'?5:3.4,fill:'var(--bc-plot, #0e1927)',stroke:color,'stroke-width':2})]);
  }
  const records = Object.entries(data.bugs).filter(([,b]) => !moduleName || b.module===moduleName)
    .sort(([,a],[,b]) => b.created.localeCompare(a.created) || a.env.localeCompare(b.env) || b.id.localeCompare(a.id));
  const listHead = el('div', view, 'bc-listhead');
  const listTitle = el('h3', listHead, '', 'Bug 明细');
  const listInfo = el('span', listTitle);
  const reset = el('button', listHead, '', '显示全部日期');
  reset.type = 'button';
  if(filterForm)view.append(filterForm);
  const list = el('div', view, 'bc-scroll');
  el('p', view, 'bc-note', '日期为北京时间。修复耗时按首次提交至最近一次有效关闭计算，包含期间的自然时间。');
  const timestamp=(cell,at,fallback)=>{
    if(!Number.isFinite(at)){cell.textContent=fallback||'—';return}
    const text=new Date(at+8*3600000).toISOString();
    el('span',cell,'',text.slice(0,10));
    el('small',cell,'',text.slice(11,19));
  };
  const duration=ms=>{
    if(!Number.isFinite(ms)||ms<0)return '—';
    const minutes=Math.floor(ms/60000);
    if(!minutes)return '不足 1 分钟';
    const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60),rest=minutes%60;
    return [days?days+' 天':'',hours?hours+' 小时':'',rest?rest+' 分钟':''].filter(Boolean).join(' ');
  };
  function showRecords(i) {
    const dated = i !== null;
    options.onSelection?.(dated?days[i]:'');
    const changes = new Map();
    if (dated) {
      for (const m of modules) {
        for (const [key,label] of [['foundIds','发现'],['closedIds','关闭'],['reopenedIds','重开']]) {
          for (const id of m.points[i][key]) {
            if (!changes.has(id)) changes.set(id,new Set());
            changes.get(id).add(label);
          }
        }
      }
    }
    const rows = dated ? records.filter(([id]) => changes.has(id)) : records;
    listInfo.textContent = (dated ? days[i]+' · ' : '')+rows.length+' 个 Bug';
    reset.hidden = !dated;
    list.replaceChildren();
    if (!rows.length) { el('p', list, 'bc-empty', dated?'当天没有符合条件的 Bug 状态变动。':'没有符合筛选条件的 Bug。'); return; }
    const table = el('table', list);
    const head = el('tr', el('thead',table));
    const cols = ['Bug 编号','模块','当前状态',...(dated?['当日变动']:[]),'提交日期','关闭日期','修复耗时','创建人','现象'];
    for (const title of cols) el('th',head,'',title).scope='col';
    const tbody = el('tbody', table);
    for (const [id,b] of rows) {
      const tr = el('tr',tbody);
      const cell = el('td',tr);
      const link = el('a',cell,'',b.id);
      link.href = new URL('#/bugs?'+new URLSearchParams({env:b.env,id:b.id}),detailBase).href;
      link.setAttribute('aria-label',b.env+' / '+b.id+' 的 Bug 记录');
      el('small',cell,'',b.env);
      el('td',tr,'',b.module);
      el('td',tr,'bc-status',b.status==='closed'?'已关闭':b.status==='open'?'未关闭':b.status);
      if (dated) el('td',tr,'',[...changes.get(id)].join('、'));
      timestamp(el('td',tr,'bc-day'),b.createdAt,b.created);
      timestamp(el('td',tr,'bc-day'),b.closedAt,b.status==='open'?'未关闭':'—');
      el('td',tr,'bc-duration',duration(b.repairMs));
      el('td',tr,'',b.creator||'—');
      const issue=el('td',tr,'bc-issue');
      if(b.issue){
        const details=el('details',issue);
        const summary=el('summary',details,'','展开现象');
        el('p',details,'',b.issue);
        details.ontoggle=()=>{summary.textContent=details.open?'收起现象':'展开现象'};
      }else issue.textContent='—';
    }
  }
  reset.onclick = () => showRecords(null);
  let active=-1;
  function inspect(i) {
    if (i===active) return;
    active=i;
    guide.setAttribute('x1',x(i)); guide.setAttribute('x2',x(i));
    for (const [key,dot] of dots) { dot.setAttribute('cx',x(i)); dot.setAttribute('cy',y(totals[i][key])); }
    dateHeading.textContent=days[i]+' · '+(moduleName||'全部模块');
    summary.textContent='累计发现 '+totals[i].found+' · 累计关闭 '+totals[i].closed;
    plot.setAttribute('aria-valuenow',String(i+1));
    plot.setAttribute('aria-valuetext',dateHeading.textContent+'，'+summary.textContent);
    dist.replaceChildren();
    const changes=p=>p.foundIds.length+p.closedIds.length+p.reopenedIds.length;
    const ranked=modules.map(m=>({name:m.name,p:m.points[i]}))
      .sort((a,b)=>changes(b.p)-changes(a.p)||b.p.found-a.p.found||a.name.localeCompare(b.name));
    for (const {name,p} of ranked) {
      const parts=[];
      for (const [k,t] of [['foundIds','发现'],['closedIds','关闭'],['reopenedIds','重开']]) {
        if (p[k].length) parts.push(t+' '+p[k].length);
      }
      if (!p.found && !parts.length) continue;
      const item=el('div',dist,'bc-mod');
      el('strong',item,'',name);
      el('span',item,'','累计发现 '+p.found+' / 关闭 '+p.closed);
      if(parts.length) el('small',item,'','当日'+parts.join(' · '));
    }
    if (!dist.firstChild) el('span',dist,'bc-days','当天无新增、关闭或重开');
  }
  function atPointer(event) {
    const matrix=svg.getScreenCTM();
    if (!matrix) return active;
    const local=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    return Math.min(days.length-1,Math.max(0,Math.round((local.x-left)*(days.length-1)/(right-left))));
  }
  plot.onpointermove=e=>inspect(atPointer(e));
  plot.onclick=e=>{const i=atPointer(e);inspect(i);showRecords(i)};
  plot.onkeydown=e=>{
    if (e.key==='Enter'||e.key===' ') { e.preventDefault();showRecords(active);return; }
    const n={ArrowLeft:active-1,ArrowRight:active+1,Home:0,End:days.length-1}[e.key];
    if (n!==undefined) { e.preventDefault();inspect(Math.max(0,Math.min(days.length-1,n))); }
  };
  inspect(days.length-1);
  const selectedDay=days.indexOf(options.filters?.eventDay);
  showRecords(selectedDay<0?null:selectedDay);
}
