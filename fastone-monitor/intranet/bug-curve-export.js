function exportBugCurve(data, moduleName, detailBase, filters={}) {
  const scope = moduleName || '';
  data=filterBugCurve(data,scope,filters);
  const modules = scope ? data.modules.filter(row => row.name === scope) : data.modules;
  if (scope && !modules.length) throw new Error('所选模块已更新，请刷新 Bug 报告后重试。');
  const bugs = Object.fromEntries(Object.entries(data.bugs).filter(([, bug]) => !scope || bug.module === scope));
  const snapshot = {days: data.days, modules, bugs, excluded: data.excluded, commit: data.commit};

  const base = new URL(detailBase || '/', window.location.href);
  if (!['http:', 'https:'].includes(base.protocol) || base.origin !== window.location.origin || base.username || base.password) {
    throw new Error('无法生成工作台内网的 Bug 记录链接。');
  }
  base.search = '';
  const filterText=[filters.status==='open'?'未关闭':filters.status==='closed'?'已关闭':'全部状态',
    filters.creator||'全部创建人','提交日期 '+(filters.start||'不限')+' 至 '+(filters.end||'不限'),
    filters.eventDay?'变动日期 '+filters.eventDay:''].filter(Boolean).join(' · ');
  const payload = JSON.stringify({snapshot, scope, filterText, detailBase: base.href}).replace(/[<>&\u2028\u2029]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const renderer = renderBugCurve.toString().replace(/<\/script/gi, '<\\/script');

  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>Bug 趋势报告</title>
<style>
:root{color-scheme:dark;--line:#304257;--panel:#111f30;--muted:#a3b3c7;--rh-line:var(--line);--rh-accent:#87c5ff;--rh-green:#73dac0}
*{box-sizing:border-box}
body{margin:0;background:#0c1623;color:#e3ebf4;font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif}
.export-page{max-width:1280px;margin:auto;padding:clamp(16px,4vw,48px)}
.export-heading{margin:0 0 22px;padding-bottom:18px;border-bottom:1px solid var(--line)}
.export-heading h1{margin:0 0 4px;font-size:clamp(24px,4vw,34px);line-height:1.3}
.export-heading p{margin:0;color:var(--muted);overflow-wrap:anywhere} a{color:#8dcaff} button,select{font:inherit}
${bugCurveStyles}
</style></head><body><main class="export-page rh">
<header class="export-heading"><h1>Bug 趋势报告</h1><p id="export-scope"></p></header>
<div id="bug-curve-root"></div></main>
<script type="application/json" id="export-data">${payload}</script>
<script nonce="${nonce}">
const {snapshot,scope,filterText,detailBase}=JSON.parse(document.getElementById('export-data').textContent);
const displayScope=scope||'全部模块';
document.title='Bug 趋势报告 · '+displayScope;
document.getElementById('export-scope').textContent=[displayScope,filterText,'提交日期按北京时间（含首尾两天）',snapshot.commit ? 'Git '+snapshot.commit.slice(0,12) : ''].filter(Boolean).join(' · ');
(${renderer})(document.getElementById('bug-curve-root'),snapshot,scope,detailBase);
</script></body></html>`;

  const name = (scope || '全部模块').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 90);
  const through = data.days.at(-1) || new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(new Blob([html], {type: 'text/html;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'Bug趋势_' + name + '_' + through + '.html';
  document.body.append(link);
  try { link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
}
