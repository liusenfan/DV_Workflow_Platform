(() => {
  const menu=document.getElementById('account-menu');
  const toggle=menu.querySelector('summary');
  const logout=document.getElementById('account-logout');
  document.getElementById('account-name').textContent=logout.textContent.replace(/ · 退出$/,'');
  logout.textContent='退出登录';

  function closeOutside(event){
    if(menu.open&&!menu.contains(event.target))menu.open=false;
  }
  document.addEventListener('pointerdown',closeOutside);
  document.addEventListener('focusin',closeOutside);
  menu.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&menu.open){
      event.preventDefault();
      menu.open=false;
      toggle.focus();
    }
  });
  window.addEventListener('hashchange',()=>{menu.open=false});
})();
