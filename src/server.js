import express from 'express';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Commerce,CommerceError,CITIES,DIETS,ALLERGENS,restaurants,dishes} from './commerce.js';
import {makeMcp,contracts} from './mcp.js';
import {runAgent} from './agent.js';

export function createApp(commerce=new Commerce()){
 const app=express();app.disable('x-powered-by');
 if(process.env.TRUST_PROXY==='1')app.set('trust proxy',1);
 app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'"],connectSrc:["'self'"],imgSrc:["'self'",'data:'],fontSrc:["'self'"],upgradeInsecureRequests:null}},crossOriginResourcePolicy:{policy:'same-origin'}}));
 app.use(express.json({limit:'128kb'}));
 const authLimit=rateLimit({windowMs:60000,limit:40,standardHeaders:true,legacyHeaders:false});
 const apiLimit=rateLimit({windowMs:60000,limit:300,standardHeaders:true,legacyHeaders:false});
 app.use('/api',apiLimit);
 const token=req=>req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]??'';
 const auth=(req,res,next)=>{try{req.userId=commerce.authenticate(token(req));next();}catch(e){next(e);}};
 const json=fn=>(req,res,next)=>{try{res.json(fn(req));}catch(e){next(e);}};
 app.get('/api/health',json(()=>({status:'ok',app:'Twiggy Genie',restaurants:restaurants.length,dishes:dishes.length,mcp:'/mcp',agent:process.env.LLM_API_KEY?'llm + deterministic guards':'local intent planner'})));
 app.get('/api/meta',json(()=>({cities:Object.keys(CITIES),diets:DIETS,allergens:ALLERGENS})));
 app.post('/api/auth/signup',authLimit,json(req=>commerce.signup(req.body.email,req.body.password,req.body.profile??req.body)));
 app.post('/api/auth/login',authLimit,json(req=>commerce.login(req.body.email,req.body.password)));
 app.post('/api/auth/logout',auth,json(req=>{commerce.logout(token(req));return {ok:true}}));
 app.post('/api/eval/token',authLimit,json(req=>commerce.evalToken(req.body)));
 app.get('/api/profile',auth,json(req=>commerce.profile(req.userId)));
 app.patch('/api/profile',auth,json(req=>commerce.updateProfile(req.userId,req.body)));
 app.get('/api/orders',auth,json(req=>({orders:commerce.orders(req.userId)})));
 const run=(name,getArgs)=>(req,res,next)=>{try{const args=contracts[name].input.parse(getArgs(req));res.json(commerce.invoke(req.userId,name,args));}catch(e){next(e);}};
 function query(req){const q={...req.query};for(const k of ['max_price','min_price','min_rating','max_eta_minutes','min_spice','max_spice','budget','limit','dishes_per_restaurant'])if(q[k]!=null)q[k]=Number(q[k]);for(const k of ['veg_only','open_only','jain_friendly','include_ineligible'])if(q[k]!=null)q[k]=q[k]==='true';if(q.exclude_allergens&&typeof q.exclude_allergens==='string')q.exclude_allergens=q.exclude_allergens.split(',');return q;}
 app.get('/api/restaurants',auth,run('search_restaurants',query));
 app.get('/api/restaurants/:restaurant_id/menu',auth,run('get_menu',req=>({...query(req),restaurant_id:req.params.restaurant_id})));
 app.get('/api/cart',auth,run('view_cart',()=>({})));
 app.post('/api/cart/items',auth,run('add_to_cart',req=>req.body));
 app.delete('/api/cart/items/:dish_id',auth,run('add_to_cart',req=>({dish_id:req.params.dish_id,action:'remove'})));
 app.post('/api/orders/preview',auth,run('preview_order',()=>({})));
 app.post('/api/orders/place',auth,run('place_order',req=>req.body));
 app.get('/api/orders/:order_id',auth,run('track_order',req=>({order_id:req.params.order_id})));
 app.post('/api/orders/:order_id/cancel',auth,run('cancel_order',req=>({order_id:req.params.order_id})));
 app.post('/api/tools/:name',auth,(req,res,next)=>{const name=req.params.name;if(!Object.hasOwn(contracts,name)){res.status(404).json({code:'UNKNOWN_TOOL'});return}run(name,r=>r.body)(req,res,next);});
 // Official SDK, stateless Streamable HTTP: one authenticated transport per request.
 app.post('/mcp',auth,async(req,res,next)=>{
  const mcp=makeMcp(commerce,req.userId), transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  try{await mcp.connect(transport);res.on('close',()=>{void transport.close();void mcp.close();});await transport.handleRequest(req,res,req.body);}
  catch(e){if(!res.headersSent)next(e);else res.end();}
 });
 app.get('/mcp',auth,(_req,res)=>res.status(405).set('Allow','POST').json({error:'Stateless server supports POST only.'}));
 app.delete('/mcp',auth,(_req,res)=>res.status(405).set('Allow','POST').end());
 const active=new Set();
 app.post('/api/chat/reset',auth,json(req=>{commerce.setChat(req.userId,{});return {ok:true};}));
 app.post('/api/chat',auth,async(req,res,next)=>{
  const id=req.userId,text=req.body?.message;
  if(typeof text!=='string'||!text.trim()||text.length>2000)return res.status(400).json({code:'INVALID_MESSAGE',message:'Enter a message of 1–2,000 characters.'});
  if(active.has(id))return res.status(409).json({code:'CHAT_BUSY',message:'Wait for the current reply.'});
  active.add(id);
  res.set({'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no','Connection':'keep-alive'});res.flushHeaders();
  const send=e=>{if(!res.destroyed&&!res.writableEnded)res.write('data: '+JSON.stringify(e)+'\n\n');};
  try{
   const out=await runAgent(commerce,id,text,send);
   // Flush readable incremental chunks, with tool events already emitted synchronously as they execute.
   for(const chunk of out.reply.match(/.{1,30}(?:\s|$)|\S+|\n/g)??[out.reply]){send({type:'delta',text:chunk});if(!res.destroyed)await new Promise(r=>setTimeout(r,5));}
   send({type:'done',action:out.action,reply:out.reply,cart:commerce.cart(id),order:out.order,metrics:{tool_calls:out.toolCalls,latency_ms:out.latency_ms,mode:out.mode,cost:out.cost}});
  }catch(e){send({type:'error',message:'Genie could not answer. Please retry.'});}
  finally{active.delete(id);res.end();}
 });
 app.get('/api/tracking/stream',auth,(req,res)=>{
  res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no','Connection':'keep-alive'});res.flushHeaders();
  const tick=()=>{try{const orders=commerce.orders(req.userId);res.write('data: '+JSON.stringify({orders})+'\n\n');}catch{res.end();}};tick();const timer=setInterval(tick,2000);res.on('close',()=>clearInterval(timer));
 });
 app.use(express.static(fileURLToPath(new URL('../public',import.meta.url))));
 app.get('/',(_req,res)=>res.sendFile(fileURLToPath(new URL('../public/index.html',import.meta.url))));
 app.use((req,res)=>res.status(404).json({code:'NOT_FOUND',message:'Route not found.'}));
 app.use((e,req,res,next)=>{
  if(res.headersSent)return next(e);
  if(e instanceof CommerceError)return res.status(e.status).json({code:e.code,message:e.message,...e.details});
  if(e?.name==='ZodError')return res.status(400).json({code:'INVALID_INPUT',message:'Invalid tool input.',issues:e.issues});
  if(e?.status===400)return res.status(400).json({code:'INVALID_JSON',message:'Invalid JSON request.'});
  console.error(e);res.status(500).json({code:'INTERNAL_ERROR',message:'Unexpected server error.'});
 });
 return app;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const port=Number(process.env.PORT??3000);createApp().listen(port,'0.0.0.0',()=>console.log('Twiggy Genie listening on http://localhost:'+port));}
