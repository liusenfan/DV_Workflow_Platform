// A port-specific browser session keeps the credential away from other HTTPS services on login-1.
(() => {
  const key = 'bach-dv-lan-session';
  const activation = 'bach-dv-lan-activation';
  if (location.pathname === '/activate' && /^#setup=[a-f0-9]{64}$/.test(location.hash)) {
    sessionStorage.setItem(activation, location.hash.slice(7));
    history.replaceState(null,'','/activate');
  }
  const send = window.fetch.bind(window);
  window.fetch = async (url, options = {}) => {
    const target = new URL(url, location.href);
    if (target.origin !== location.origin) return send(url, options);
    const headers = new Headers(options.headers);
    const token = sessionStorage.getItem(key);
    if (token) headers.set('X-Workbench-Session', token);
    if (['/activate','/auth/activate'].includes(target.pathname) && sessionStorage.getItem(activation)) {
      headers.set('X-Workbench-Setup',sessionStorage.getItem(activation));
    }
    const response = await send(url, {...options, headers, credentials:'omit'});
    if (target.pathname === '/auth/login' && response.ok) {
      const result = await response.clone().json();
      sessionStorage.setItem(key, result.session);
    }
    if (['/auth/logout','/auth/change-password'].includes(target.pathname) && response.ok) sessionStorage.removeItem(key);
    if (target.pathname === '/auth/activate' && response.ok) sessionStorage.removeItem(activation);
    return response;
  };
  if (document.currentScript.hasAttribute('data-entry')) {
    // Old bookmarks include a hash belonging to the former standalone document.
    // The hash never reaches the gateway, so translate it here before loading the view.
    const path=location.pathname;
    if(['/monitor','/project-view','/shared-bugs','/shared-nodes'].includes(path)){
      const route=location.hash.slice(2), params=new URLSearchParams(location.search);
      const project=path==='/project-view'||path==='/shared-nodes';
      const scope=project?'?scope=project':'';
      let target='resources'+scope;
      if(path==='/shared-bugs'||route==='project-bugs'){
        const env=params.get('env'),id=params.get('id');
        target='bugs'+(env&&id?'?'+new URLSearchParams({env,id}):'');
      }else if(/^node\/(?:compute-1|login-1)$/.test(route)){
        target='resources?node='+route.slice(5)+(project?'&scope=project':'');
      }else if(route==='regression')target='local-regression'+scope;
      else if(/^run\/[a-f0-9]{32}$/.test(route))target=route+scope;
      else if(/^archive\/[a-f0-9]{64}$/.test(route))target=(project?'project-':'')+route;
      else if(route==='report-import')target=route+scope;
      else if(route==='catalog')target='tasks';
      else if(route==='case-history')target='cases';
      else if(route.startsWith('case-history/')){
        target='cases';
        try{target+='?'+new URLSearchParams({q:decodeURIComponent(route.slice(13))})}catch{}
      }
      location.replace('/#/'+target);
      return;
    }
    fetch(location.pathname, {headers:{'X-Workbench-View':'1'}}).then(async response => {
      if (!response.ok) throw Error((await response.json()).message);
      const html = await response.text();
      document.open(); document.write(html); document.close();
    }).catch(error => {document.body.textContent = error.message || '工作台暂时不可用。';});
  }
})();
