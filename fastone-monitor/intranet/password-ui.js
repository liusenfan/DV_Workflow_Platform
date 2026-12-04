const form=document.getElementById('change-password');
const message=document.getElementById('message');
const fields=form.elements;
document.getElementById('show-password').onchange=e=>{
  for(const input of [fields.currentPassword,fields.newPassword,fields.confirmation])
    input.type=e.target.checked?'text':'password';
};
form.onsubmit=async e=>{
  e.preventDefault();
  if(fields.newPassword.value!==fields.confirmation.value){
    message.textContent='两次输入的新密码不一致。';fields.confirmation.focus();return;
  }
  const button=form.querySelector('[type=submit]');
  button.disabled=true;message.textContent='';
  try{
    const response=await fetch('/auth/change-password',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({currentPassword:fields.currentPassword.value,newPassword:fields.newPassword.value,confirmation:fields.confirmation.value})});
    const data=await response.json();
    message.textContent=data.message;
    if(response.ok||response.status===401){
      form.reset();form.hidden=true;document.getElementById('login-again').hidden=false;
      document.getElementById('login-again').focus();
    }
  }catch{message.textContent='未收到确认，请检查连接后重试。'}finally{button.disabled=false}
};
