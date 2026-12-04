// The standalone monitor and the workbench use the same Bug controls and handlers.
// Extract only that feature when the gateway assembles its first-party assets.
import {readFileSync} from 'node:fs';
const dateControls='<div class="pb-date-range"><label>起始日期<input id="pb-date-start" type="date" required></label><span>至</span><label>结束日期<input id="pb-date-end" type="date" required></label></div>';
const dateHandlers=readFileSync(new URL('./bug-date-range.js',import.meta.url),'utf8');
function part(page, beginning, following) {
  const start = page.indexOf(beginning);
  const end = page.indexOf(following, start + beginning.length);
  if (start < 0 || end < 0) throw Error('Missing Bug component boundary: ' + beginning);
  return page.slice(start, end).trim();
}

export function buildNativeBugs(sharedBugsPage) {
  const markup = part(sharedBugsPage, '<section id="project-bugs" hidden>', '<section id="case-history"')
    .replace('<section id="project-bugs" hidden>', '<section id="project-bugs" aria-label="项目 Bug 库">')
    .replace('每周 Bug 统计','Bug 统计')
    .replace(/<select id="pb-week"[^>]*><\/select>/,dateControls)
    .replace('  <ol><li><div class="pb-line">','  <p id="pb-date-error" role="status" hidden></p><ol><li><div class="pb-line">')
    .replace(/(<div class="pb-filters") style="[^"]*"/, '$1');
  const handlers = part(sharedBugsPage, 'let pbStarted=', 'let casePage=')
    .replace(/let pbWeekSelection=null;[\s\S]*?q\('pb-week'\)\.onchange=pbWeek;/,()=>dateHandlers)
    .replace("location.pathname==='/shared-bugs'?new URLSearchParams(location.search):null", 'params')
    .replace(",...(sshKey?{Authorization:'Bearer '+sshKey}:{})", '');
  if (!markup.includes('id="pb-date-error"') || !handlers.includes('function pbRangeRows') ||
      !handlers.includes('let pbLink=params;') || !handlers.includes("fetch('/api/shared-bugs'") ||
      !handlers.includes("fetch('/api/bug-github'") || handlers.includes('sshKey')) {
    throw Error('Unexpected Bug component API wiring');
  }
  return `function mountNativeBugs() {
  const host = document.getElementById('native-bugs');
  if (!host) return;
  const params = new URLSearchParams(location.hash.split('?')[1]);
  host.innerHTML = ${JSON.stringify(markup)};
  if (params.get('env') && params.get('id')) {
    const back = document.createElement('a');
    back.className = 'pb-return'; back.href = '#/reports?tab=bugs';
    back.textContent = '‹ 返回 Bug 报告'; host.prepend(back);
  }
  const q = id => host.querySelector('#' + id);
  const apiRead = (url, options) => fetch(url, options);
  function reportElement(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text ?? '';
    return element;
  }
${handlers}
  pbLoad();
}`;
}
