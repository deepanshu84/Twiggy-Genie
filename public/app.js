const $=id=>document.getElementById(id), money=n=>'₹'+Number(n||0).toLocaleString('en-IN');
const htmlEscape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const title=s=>String(s).replaceAll('_',' ').replace(/^./,x=>x.toUpperCase());
const defaultProfile={city:'Bengaluru',diet:'veg',allergens:['peanut'],budget:500,address:'Bengaluru'};
let token=sessionStorage.getItem('twiggy_token'),profile=defaultProfile,cart={items:[],total:0},userEmail=sessionStorage.getItem('twiggy_email'),speak=false,busy=false,trackingAbort,orderList=[],currentOrder=null,toastTimer;
const meta=await fetch('/api/meta').then(r=>r.json()).catch(()=>({cities:['Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune'],diets:['veg','jain','eggetarian','nonveg'],allergens:['peanut','tree_nut','dairy','gluten','soy','egg','shellfish']}));
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,3400);}
async function api(path,options={}){
 const headers={'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...options.headers};
 const r=await fetch(path,{...options,headers,body:options.body===undefined?undefined:JSON.stringify(options.body)});
 const j=await r.json();if(!r.ok)throw new Error(j.message??'Request failed');return j;
}
function identity(result,email){token=result.token;profile=result.profile;userEmail=email??null;sessionStorage.setItem('twiggy_token',token);if(email)sessionStorage.setItem('twiggy_email',email);else sessionStorage.removeItem('twiggy_email');renderProfile();startTracking();}
async function init(){
 try{if(token){profile=await api('/api/profile');renderProfile();startTracking();}else identity(await api('/api/eval/token',{method:'POST',body:defaultProfile}));renderCart(await api('/api/cart'));
  const info=await api('/api/health');$('agent-mode').innerHTML='<span class="status-dot"></span> '+(info.agent.startsWith('llm')?'AI connected':'Genie ready');
 }catch(e){sessionStorage.removeItem('twiggy_token');token=null;toast('Could not connect. Please sign in or try again.');authDialog('login');}
}
function renderProfile(){
 const dietLabel={veg:'Vegetarian',nonveg:'Non-veg',jain:'Jain',eggetarian:'Eggetarian'};
 $('preferences').replaceChildren();
 const add=(txt,cls='')=>{const pill=document.createElement('span');pill.className='pill '+cls;pill.textContent=txt;$('preferences').append(pill)};
 add('✓ '+dietLabel[profile.diet]);for(const a of profile.allergens)add('No '+a.replaceAll('_',' '),'warning');add(money(profile.budget)+' budget','neutral');
 $('location-city').textContent=profile.city;$('location-address').textContent=profile.address??profile.city;$('user-city').textContent=profile.city+', IN';$('user-label').textContent=userEmail?userEmail.split('@')[0]:'Guest session';$('avatar').textContent=(userEmail?.[0]??'G').toUpperCase();
}
function dishEmoji(name){return /biryani|rice/.test(name.toLowerCase())?'🍚':/dosa|idli/.test(name.toLowerCase())?'🥞':/brownie|gulab|custard|rasmalai/.test(name.toLowerCase())?'🍨':/salad|sprouts/.test(name.toLowerCase())?'🥗':'🍲'}
function renderCart(c){
 cart=c;$('cart-count').textContent=c.items.reduce((n,i)=>n+i.quantity,0);$('subtotal').textContent=money(c.subtotal);$('total').textContent=money(c.total);$('review-cart').disabled=!c.items.length||busy;
 const el=$('cart-items');el.replaceChildren();
 if(!c.items.length){el.innerHTML='<div class="empty-cart"><div class="empty-icon">🛍</div><b>Nothing in your cart yet</b><p>Start a conversation and I’ll help you find something delicious.</p></div>';}else{
  for(const i of c.items){
   const node=document.createElement('div');node.className='cart-item';
   node.innerHTML='<div class="cart-item-top"><div class="dish-icon">'+dishEmoji(i.name)+'</div><div><b>'+htmlEscape(i.name)+'</b><small>'+htmlEscape(i.restaurant_name)+' · '+i.eta_minutes+' min</small></div></div><div class="cart-item-data"><div class="quantity-control"><button aria-label="Decrease quantity">−</button><span>'+i.quantity+'</span><button aria-label="Increase quantity">+</button></div><b>'+money(i.line_total)+'</b></div>';
   const [minus,plus]=node.querySelectorAll('button');minus.disabled=plus.disabled=busy;minus.onclick=()=>setQuantity(i.dish_id,Math.max(0,i.quantity-1));plus.onclick=()=>setQuantity(i.dish_id,i.quantity+1);el.append(node);
  }
 }
 $('cart-warning').hidden=!(c.requires_additional_confirmation||c.above_default_budget);
 $('cart-warning').textContent=c.requires_additional_confirmation?'High-value order: two explicit approvals are required.':c.above_default_budget?'Above your default budget. Review before ordering.':'';
}
async function setQuantity(dish_id,quantity){if(busy)return;try{renderCart(await api('/api/cart/items',{method:'POST',body:{dish_id,quantity,action:'set'}}));document.querySelectorAll('.quick-actions').forEach(x=>x.remove());toast('Cart updated. Review again before ordering.');}catch(e){toast(e.message)}}
const scrollBottom=()=>$('conversation').scrollTo({top:$('conversation').scrollHeight,behavior:'smooth'});
function addUser(text){$('welcome').hidden=true;const msg=document.createElement('div');msg.className='message user';const bubble=document.createElement('div');bubble.className='bubble';bubble.textContent=text;msg.append(bubble);$('messages').append(msg);scrollBottom();}
function addAssistant(){
 const msg=document.createElement('div');msg.className='message assistant';msg.innerHTML='<div class="assistant-avatar">✦</div><div class="assistant-body"><div class="assistant-title">Genie</div><details class="trace" open hidden><summary>Working with Twiggy tools…</summary><div class="trace-list"></div></details><div class="reply">Thinking…</div><div class="metric"></div></div>';$('messages').append(msg);scrollBottom();
 return {msg,reply:msg.querySelector('.reply'),details:msg.querySelector('details'),list:msg.querySelector('.trace-list'),metric:msg.querySelector('.metric'),count:0,started:false};
}
function eventTrace(target,event){
 target.details.hidden=false;
 if(event.type==='tool_start'){const row=document.createElement('div');row.className='trace-row working';row.dataset.name=event.name;row.innerHTML='<span class="trace-status">◌</span><b>'+htmlEscape(event.name)+'</b><small>Running…</small>';row.title=JSON.stringify(event.args);target.list.append(row);}
 else{const row=[...target.list.children].reverse().find(n=>n.dataset.name===event.name&&n.classList.contains('working'));if(row){row.classList.remove('working');if(!event.ok)row.classList.add('error');row.querySelector('.trace-status').textContent=event.ok?'✓':'!';row.querySelector('small').textContent=event.summary+' · '+event.ms+' ms';}target.count++;target.details.querySelector('summary').textContent=target.count+' tool call'+(target.count===1?'':'s')+' · '+(event.ok?'Verified':'Blocked');}
}
async function readSSE(response,callback){if(!response.ok){const j=await response.json();throw Error(j.message??'Request failed');}const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let ix;while((ix=buffer.indexOf('\n\n'))!==-1){const raw=buffer.slice(0,ix);buffer=buffer.slice(ix+2);const line=raw.split('\n').find(l=>l.startsWith('data: '));if(line)callback(JSON.parse(line.slice(6)));}}}
function quickActions(target,action){if(!['preview','high_confirmation'].includes(action))return;const box=document.createElement('div');box.className='quick-actions';const yes=document.createElement('button');yes.className='primary';yes.textContent=action==='high_confirmation'?'Confirm high-value order':'Yes, place order';yes.onclick=()=>sendMessage('yes');const no=document.createElement('button');no.textContent='Not now';no.onclick=()=>sendMessage('no');box.append(yes,no);target.msg.querySelector('.assistant-body').append(box);}
async function sendMessage(text){
 if(busy||!text.trim())return;if(!token){authDialog('login');return}
 busy=true;document.querySelectorAll('.quick-actions').forEach(x=>x.remove());$('prompt').value='';$('send').disabled=true;renderCart(cart);addUser(text);const target=addAssistant();
 try{
  const response=await fetch('/api/chat',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({message:text})});
  await readSSE(response,event=>{
   if(event.type==='tool_start'||event.type==='tool_result')eventTrace(target,event);
   if(event.type==='delta'){if(!target.started){target.reply.textContent='';target.started=true;}target.reply.textContent+=event.text;}
   if(event.type==='error'){target.reply.textContent=event.message;}
   if(event.type==='done'){target.reply.textContent=event.reply;target.details.open=false;target.metric.textContent=event.metrics.tool_calls+' tools · '+event.metrics.latency_ms+' ms · '+(event.metrics.mode==='llm'?'LLM planner':'Local planner');renderCart(event.cart);if(event.order){currentOrder=event.order;renderTracking(event.order)}quickActions(target,event.action);if(speak&&'speechSynthesis'in window){speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(event.reply);u.lang='en-IN';speechSynthesis.speak(u);}}
   scrollBottom();
  });
 }catch(e){target.reply.textContent='Sorry, '+e.message+'. Please try again.'}
 finally{busy=false;$('send').disabled=false;renderCart(cart);$('prompt').focus();scrollBottom();}
}
function renderTracking(order){
 const el=$('tracking');if(!order){el.hidden=true;return;}el.hidden=false;el.replaceChildren();const head=document.createElement('h3');head.textContent='Live order tracking';const sub=document.createElement('div');sub.className='tracking-id';sub.textContent=order.order_id+' · '+title(order.status);el.append(head,sub);
 if(order.status==='CANCELLED'){el.append('Cancelled');return;}
 for(const st of order.timeline){const row=document.createElement('div');row.className='tracking-step'+(st.complete?' done':'');const marker=document.createElement('span');marker.textContent=st.complete?'✓':'·';row.append(marker,document.createTextNode(title(st.status)));el.append(row)}
 if(['PLACED','ACCEPTED','PREPARING'].includes(order.status)){const btn=document.createElement('button');btn.className='tracking-cancel';btn.textContent='Cancel order';btn.onclick=()=>sendMessage('cancel my order');el.append(btn)}
}
function startTracking(){trackingAbort?.abort();trackingAbort=new AbortController();const signal=trackingAbort.signal;fetch('/api/tracking/stream',{headers:{Authorization:'Bearer '+token},signal}).then(r=>readSSE(r,({orders})=>{orderList=orders;$('order-count').textContent=orders.length||'';currentOrder=orders[0]??null;renderTracking(currentOrder)})).catch(()=>{});}
function dialogHead(title,caption=''){return '<div class="dialog-head"><div><h2>'+htmlEscape(title)+'</h2><p>'+htmlEscape(caption)+'</p></div><button class="close-dialog" aria-label="Close">×</button></div>'}
function showDialog(content){$('dialog-content').innerHTML=content;$('dialog-content').querySelector('.close-dialog').onclick=()=>$('dialog').close();if(!$('dialog').open)$('dialog').showModal();}
function profileFields(){
 return '<div class="form-grid"><label class="field">City<select name="city">'+meta.cities.map(c=>'<option '+(profile.city===c?'selected':'')+'>'+c+'</option>').join('')+'</select></label><label class="field">Diet<select name="diet">'+meta.diets.map(d=>'<option value="'+d+'" '+(profile.diet===d?'selected':'')+'>'+title(d)+'</option>').join('')+'</select></label></div><label class="field">Delivery address<input name="address" maxlength="300" required value="'+htmlEscape(profile.address??profile.city)+'"></label><label class="field">Default budget (₹)<input name="budget" type="number" min="1" max="100000" required value="'+profile.budget+'"></label><div class="field">Avoid allergens</div><div class="checks">'+meta.allergens.map(a=>'<label class="check"><input type="checkbox" name="allergens" value="'+a+'" '+(profile.allergens.includes(a)?'checked':'')+'>'+title(a)+'</label>').join('')+'</div>';
}
function formProfile(form){const f=new FormData(form);return {city:f.get('city'),diet:f.get('diet'),address:f.get('address'),budget:Number(f.get('budget')),allergens:f.getAll('allergens')}}
function profileDialog(){showDialog(dialogHead('Your preferences','Your profile protects every tool call, including external AI assistants.')+'<form id="profile-form">'+profileFields()+'<div class="error-message" id="form-error"></div><button class="dialog-primary">Save preferences</button></form>');$('profile-form').onsubmit=async e=>{e.preventDefault();try{profile=await api('/api/profile',{method:'PATCH',body:formProfile(e.target)});renderProfile();renderCart(await api('/api/cart'));document.querySelectorAll('.quick-actions').forEach(x=>x.remove());$('dialog').close();toast('Preferences saved. Unsafe cart items were removed.');}catch(err){$('form-error').textContent=err.message;}}}
function authDialog(mode='login'){
 const signup=mode==='signup';showDialog(dialogHead(userEmail?'Your account':signup?'Create account':'Welcome to Twiggy','Sign up or log in to keep your own profile, cart and order history.')+(userEmail?'<p>Signed in as <b>'+htmlEscape(userEmail)+'</b></p><button id="logout" class="dialog-primary">Sign out</button>':'<form id="auth-form"><label class="field">Email<input name="email" type="email" required placeholder="you@example.com"></label><label class="field">Password<input name="password" type="password" required minlength="8" maxlength="128" placeholder="At least 8 characters"></label>'+(signup?profileFields():'')+'<div class="error-message" id="form-error"></div><button class="dialog-primary">'+(signup?'Create account':'Log in')+'</button></form><button id="switch-auth" class="dialog-secondary">'+(signup?'Already a member? Log in':'New here? Create an account')+'</button><button id="continue-guest" class="dialog-secondary">Continue as guest</button>'));
 if(userEmail){$('logout').onclick=async()=>{try{await api('/api/auth/logout',{method:'POST'});}catch{}sessionStorage.clear();location.reload();};return;}
 $('switch-auth').onclick=()=>authDialog(signup?'login':'signup');$('continue-guest').onclick=()=>$('dialog').close();
 $('auth-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),email=f.get('email');try{const result=await api('/api/auth/'+(signup?'signup':'login'),{method:'POST',body:{email,password:f.get('password'),...(signup?{profile:formProfile(e.target)}:{})}});identity(result,email);renderCart(await api('/api/cart'));$('messages').replaceChildren();$('welcome').hidden=false;$('dialog').close();toast('You are signed in.');}catch(err){$('form-error').textContent=err.message;}};
}
function mcpDialog(){showDialog(dialogHead('Connect your AI assistant','Use this authenticated Streamable HTTP endpoint in MCP Inspector or another compatible client.')+'<label class="field">Server URL<div class="codebox" id="mcp-url"></div></label><label class="field">Authorization header<div class="codebox" id="mcp-auth">Bearer ••••••••••••</div></label><button class="dialog-primary" id="copy-mcp">Copy VS Code MCP config</button><div class="error-message" id="mcp-error"></div><p class="trust-note">Your bearer token is private. Do not share it or commit it to GitHub.</p>');$('mcp-url').textContent=location.origin+'/mcp';$('copy-mcp').onclick=async()=>{try{await navigator.clipboard.writeText(JSON.stringify({servers:{twiggy:{type:'http',url:location.origin+'/mcp',headers:{Authorization:'Bearer '+token}}}},null,2));toast('MCP configuration copied.');}catch{$('mcp-error').textContent='Clipboard unavailable. Use the endpoint with your own test token.';}}}
function ordersDialog(){showDialog(dialogHead('My orders','Your recent order history.')+'<div id="orders-list" class="order-list"></div>');const list=$('orders-list');if(!orderList.length){list.textContent='No orders yet. Your confirmed orders will appear here.';return;}for(const order of orderList){const el=document.createElement('div');el.className='order-card';el.innerHTML='<b>'+htmlEscape(order.order_id)+' · '+htmlEscape(title(order.status))+'</b>'+htmlEscape(order.cart.items.map(i=>i.quantity+' × '+i.name).join(', '))+'<br>'+money(order.cart.total);list.append(el);}}
$('send').onclick=()=>sendMessage($('prompt').value);$('prompt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendMessage($('prompt').value)}};$('prompt').oninput=e=>{e.target.style.height='auto';e.target.style.height=Math.min(138,e.target.scrollHeight)+'px'};
document.querySelectorAll('[data-prompt]').forEach(btn=>btn.onclick=()=>sendMessage(btn.dataset.prompt));
$('review-cart').onclick=()=>sendMessage('show my cart');$('edit-profile').onclick=profileDialog;$('nav-profile').onclick=profileDialog;$('open-auth').onclick=()=>authDialog('login');$('nav-orders').onclick=ordersDialog;$('nav-mcp').onclick=mcpDialog;$('nav-chat').onclick=()=>$('prompt').focus();$('mobile-cart').onclick=()=>$('cart-panel').classList.toggle('open');$('mobile-account').onclick=()=>authDialog('login');
$('new-chat').onclick=async()=>{if(busy)return;try{await api('/api/chat/reset',{method:'POST'});$('messages').replaceChildren();$('welcome').hidden=false;toast('New conversation. Your current cart is retained.');}catch(e){toast(e.message)}};
$('voice-toggle').onclick=()=>{speak=!speak;$('voice-toggle').setAttribute('aria-pressed',String(speak));if(!speak&&'speechSynthesis'in window)speechSynthesis.cancel();toast(speak?'Spoken replies on':'Spoken replies off')};
$('microphone').onclick=()=>{const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;if(!SpeechRecognition){toast('Voice input is not supported in this browser. Try Chrome.');return;}const rec=new SpeechRecognition();rec.lang='en-IN';rec.interimResults=false;rec.onstart=()=>{toast('Listening…');$('microphone').setAttribute('aria-pressed','true')};rec.onend=()=>$('microphone').setAttribute('aria-pressed','false');rec.onresult=e=>{$('prompt').value=e.results[0][0].transcript;$('prompt').focus();};rec.onerror=()=>toast('Voice input unavailable. Check microphone permissions.');try{rec.start()}catch{toast('Could not start microphone')}};
const hour=Number(new Intl.DateTimeFormat('en-IN',{hour:'2-digit',hourCycle:'h23',timeZone:'Asia/Kolkata'}).format(new Date()));
const meal=hour<11?'breakfast':hour<16?'lunch':hour<19?'snack':'dinner';
$('meal-suggestion').dataset.prompt='Find me a light healthy '+meal;
$('meal-suggestion').querySelector('small').textContent='Find a nourishing '+meal;
await init();
