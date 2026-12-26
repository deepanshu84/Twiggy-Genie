import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const CITIES = {
 Bengaluru:[12.9716,77.5946], Mumbai:[19.076,72.8777], Delhi:[28.6139,77.209],
 Hyderabad:[17.385,78.4867], Chennai:[13.0827,80.2707], Pune:[18.5204,73.8567]
};
export const DIETS=['veg','jain','eggetarian','nonveg'];
export const ALLERGENS=['peanut','tree_nut','dairy','gluten','soy','egg','shellfish'];
const catalog = name => JSON.parse(readFileSync(new URL('../data/twiggy_genie_v1/'+name+'.json',import.meta.url),'utf8'));
export const restaurants=catalog('restaurants');
export const dishes=catalog('dishes');
const R=new Map(restaurants.map(r=>[r.id,r])), D=new Map(dishes.map(d=>[d.id,d]));
const byRestaurant=new Map(restaurants.map(r=>[r.id,dishes.filter(d=>d.restaurant_id===r.id)]));
const normalized=s=>String(s??'').toLowerCase().trim();
const clamp=(x,min,max)=>Math.min(max,Math.max(min,x));
const hash=s=>createHash('sha256').update(s).digest('hex');
const safeEq=(a,b)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export class CommerceError extends Error { constructor(code,message,status=400,details={}){super(message);Object.assign(this,{code,status,details});} }
const fail=(code,message,status,details)=>{throw new CommerceError(code,message,status,details)};
export function allergenName(a){
 const x=normalized(a).replace(/[ -]+/g,'_');
 const aliases={peanuts:'peanut',groundnut:'peanut',groundnuts:'peanut',nuts:'tree_nut',tree_nuts:'tree_nut',milk:'dairy',lactose:'dairy',wheat:'gluten',eggs:'egg',soya:'soy',prawn:'shellfish',prawns:'shellfish',shrimp:'shellfish',crab:'shellfish'};
 return aliases[x]??x;
}
export function effectiveAllergens(d){
 const n=normalized(d.name), a=new Set(d.allergens.map(allergenName));
 // Conservative obvious-name checks supplement the structured tags; never remove source warnings.
 if(/peanut|groundnut/.test(n))a.add('peanut');
 if(/prawn|shrimp|crab|shellfish/.test(n))a.add('shellfish');
 if(/\begg\b/.test(n)||d.veg_type==='egg')a.add('egg');
 if(/paneer|butter|rasmalai|custard|makhani|gulab jamun/.test(n))a.add('dairy');
 return [...a].sort();
}
export function dietAllows(d,diet){
 if(diet==='jain')return d.veg_type==='veg'&&d.jain_friendly&&!/\b(aloo|onion|garlic|potato)\b/i.test(d.name);
 if(diet==='veg')return d.veg_type==='veg';
 if(diet==='eggetarian')return ['veg','egg'].includes(d.veg_type);
 return true;
}
export function profileInput(x={}){
 const diet=normalized(x.diet??'veg'), city=Object.keys(CITIES).find(c=>normalized(c)===normalized(x.city??'Bengaluru'));
 if(!DIETS.includes(diet)||!city) fail('INVALID_PROFILE','Choose a supported diet and city.');
 if(x.allergens!==undefined&&!Array.isArray(x.allergens))fail('INVALID_PROFILE','Allergens must be an array.');
 const allergens=[...new Set((x.allergens??[]).map(allergenName))];
 if(allergens.some(a=>!ALLERGENS.includes(a)))fail('INVALID_PROFILE','Unsupported allergen.',400,{supported:ALLERGENS});
 const budget=Number(x.budget??500);if(!Number.isFinite(budget)||budget<1||budget>100000)fail('INVALID_PROFILE','Budget must be ₹1–₹100,000.');
 const lat=Number(x.lat??CITIES[city][0]), lng=Number(x.lng??CITIES[city][1]);
 if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)fail('INVALID_PROFILE','Invalid coordinates.');
 return {diet,city,allergens,budget,lat,lng,address:String(x.address??city).slice(0,300)};
}
export function distanceKm(a,b){
 const rad=v=>v*Math.PI/180, dlat=rad(b.lat-a.lat), dlng=rad(b.lng-a.lng);
 const h=Math.sin(dlat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dlng/2)**2;
 return 6371*2*Math.asin(Math.min(1,Math.sqrt(h)));
}
export const travelMinutes=(r,p)=>Math.max(1,Math.ceil(distanceKm(r,p)/22*60));
export const deliveryEta=(d,p)=>d.prep_minutes+travelMinutes(R.get(d.restaurant_id),p);
function issues(d,p,extra={}){
 const allergens=new Set([...p.allergens,...(extra.exclude_allergens??extra.allergens??[]).map(allergenName)]);
 const conflict=effectiveAllergens(d).filter(a=>allergens.has(a));
 const requestedDiet=extra.diet??(extra.jain_friendly?'jain':extra.veg_only||extra.veg?'veg':null);
 return [...(!dietAllows(d,p.diet)||requestedDiet&&!dietAllows(d,requestedDiet)?['diet']:[]),...conflict.map(a=>'allergen:'+a)];
}
const dishDTO=(d,p)=>({...d,allergens:effectiveAllergens(d),eta_minutes:deliveryEta(d,p),delivery_eta_minutes:deliveryEta(d,p),eligible:issues(d,p).length===0});
const restDTO=(r,p)=>{const {description,...safe}=r;return {...safe,distance_km:Number(distanceKm(r,p).toFixed(2)),travel_minutes:travelMinutes(r,p)};};
function matches(d,r,p,f){
 if(issues(d,p,f).length)return false;
 const q=normalized(f.dish_query??f.dish_name??'');
 if(q&&!normalized(d.name).includes(q))return false;
 if(f.veg_type&&d.veg_type!==f.veg_type)return false;
 if(f.min_price!=null&&d.price<f.min_price)return false;
 const max=f.max_price??f.price_max??f.budget;
 if(max!=null&&d.price>max)return false;
 if(f.min_spice!=null&&d.spice_level<f.min_spice)return false;
 if(f.max_spice!=null&&d.spice_level>f.max_spice)return false;
 if(f.spice_level!=null&&d.spice_level!==f.spice_level)return false;
 const maxEta=f.max_eta_minutes??f.max_delivery_minutes??f.max_eta??f.delivery_eta;
 if(maxEta!=null&&deliveryEta(d,p)>maxEta)return false;
 return true;
}
export const STATUS=['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];
export class Commerce {
 constructor(path=process.env.DB_PATH??'var/twiggy.db'){
  if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
  this.db=new DatabaseSync(path);
  this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,profile TEXT NOT NULL,profile_version INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS carts(user_id TEXT PRIMARY KEY REFERENCES users(id),version INTEGER NOT NULL DEFAULT 0,max_total REAL);
  CREATE TABLE IF NOT EXISTS cart_items(user_id TEXT NOT NULL REFERENCES users(id),dish_id TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 99),PRIMARY KEY(user_id,dish_id));
  CREATE TABLE IF NOT EXISTS confirmations(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),cart_version INTEGER NOT NULL,profile_version INTEGER NOT NULL,total INTEGER NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),snapshot TEXT NOT NULL,created INTEGER NOT NULL,cancelled INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS chat_state(user_id TEXT PRIMARY KEY REFERENCES users(id),state TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS order_owner ON orders(user_id,created);
  CREATE INDEX IF NOT EXISTS confirmation_owner ON confirmations(user_id);
  `);
 }
 tx(fn){this.db.exec('BEGIN IMMEDIATE');try{let out=fn();this.db.exec('COMMIT');return out}catch(e){this.db.exec('ROLLBACK');throw e}}
 signup(email,password,profile,evalUser=false){
  email=normalized(email);if(!evalUser&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||typeof password!=='string'||password.length<8||password.length>128))fail('INVALID_CREDENTIALS','Enter a valid email and a password of 8–128 characters.');
  const p=profileInput(profile), id=randomUUID(),salt=randomBytes(16).toString('hex');
  const passwordHash=evalUser?'!':salt+':'+scryptSync(password,salt,64).toString('hex');
  return this.tx(()=>{if(this.db.prepare('SELECT 1 FROM users WHERE email=?').get(email))fail('EMAIL_EXISTS','Email already registered.',409);
   this.db.prepare('INSERT INTO users(id,email,password,profile) VALUES (?,?,?,?)').run(id,email,passwordHash,JSON.stringify(p));
   this.db.prepare('INSERT INTO carts(user_id) VALUES (?)').run(id);
   return this.session(id);
  });
 }
 evalToken(profile){return this.signup(randomUUID()+'@eval.invalid','',profile,true);}
 session(id){const token=randomBytes(32).toString('base64url');this.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hash(token),id,Date.now()+7*86400000);return {token,user_id:id,profile:this.profile(id)};}
 login(email,password){const row=this.db.prepare('SELECT * FROM users WHERE email=?').get(normalized(email));if(!row||row.password==='!'||typeof password!=='string'||password.length>128)fail('INVALID_CREDENTIALS','Invalid email or password.',401);const [salt,expected]=row.password.split(':');if(!safeEq(scryptSync(password,salt,64).toString('hex'),expected))fail('INVALID_CREDENTIALS','Invalid email or password.',401);return this.session(row.id);}
 authenticate(token){if(typeof token!=='string'||token.length>200)fail('UNAUTHORIZED','Bearer token required.',401);const row=this.db.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires>?').get(hash(token),Date.now());if(!row)fail('UNAUTHORIZED','Invalid or expired bearer token.',401);return row.user_id;}
 logout(token){this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token));}
 profile(id){const row=this.db.prepare('SELECT profile FROM users WHERE id=?').get(id);if(!row)fail('UNAUTHORIZED','User not found.',401);return JSON.parse(row.profile);}
 updateProfile(id,patch){return this.tx(()=>{const p=profileInput({...this.profile(id),...patch,...(patch.city&&!patch.lat?{lat:undefined,lng:undefined}: {})});this.db.prepare('UPDATE users SET profile=?,profile_version=profile_version+1 WHERE id=?').run(JSON.stringify(p),id);
  // A new profile can make the cart unsafe. Remove incompatible rows before exposing it.
  for(const row of this.db.prepare('SELECT * FROM cart_items WHERE user_id=?').all(id)){const d=D.get(row.dish_id);if(issues(d,p).length||R.get(d.restaurant_id).city!==p.city)this.db.prepare('DELETE FROM cart_items WHERE user_id=? AND dish_id=?').run(id,d.id);}
  this.db.prepare('UPDATE carts SET version=version+1,max_total=NULL WHERE user_id=?').run(id);return p;});}
 search(id,f={}){
  const p=this.profile(id);const city=f.city??p.city, q=normalized(f.query??f.restaurant_name??f.name), cuisine=normalized(f.cuisine);
  const rows=restaurants.filter(r=>normalized(r.city)===normalized(city)&&normalized(r.city)===normalized(p.city)&&(f.open_only===false||r.is_open)&&(!cuisine||normalized(r.cuisine).includes(cuisine))&&r.rating>=(f.min_rating??f.rating??0));
  const hits=[];
  for(const r of rows){
   let ds=byRestaurant.get(r.id).filter(d=>matches(d,r,p,f)&&(!q||normalized(r.name+' '+r.cuisine).includes(q)||normalized(d.name).includes(q)));
   if(!ds.length)continue;
   ds.sort((a,b)=> f.sort_by==='price'?a.price-b.price:f.sort_by==='eta'?deliveryEta(a,p)-deliveryEta(b,p):b.rating-a.rating||a.price-b.price);
   hits.push({...restDTO(r,p),min_price:Math.min(...ds.map(d=>d.price)),eta_minutes:Math.min(...ds.map(d=>deliveryEta(d,p))),matching_dishes:ds.slice(0,clamp(f.dishes_per_restaurant??8,1,25)).map(d=>dishDTO(d,p)),match_count:ds.length});
  }
  hits.sort((a,b)=>f.sort_by==='price'?a.min_price-b.min_price:f.sort_by==='eta'?a.eta_minutes-b.eta_minutes:b.rating-a.rating||a.eta_minutes-b.eta_minutes);
  return {restaurants:hits.slice(0,clamp(f.limit??10,1,30)),count:hits.length,city:p.city,profile_filters:{diet:p.diet,allergens:p.allergens}};
 }
 menu(id,f){const p=this.profile(id),r=R.get(f.restaurant_id);if(!r||r.city!==p.city)fail('RESTAURANT_NOT_FOUND','Restaurant is unavailable in your city.',404);
  const ds=byRestaurant.get(r.id).filter(d=>f.include_ineligible?true:matches(d,r,p,f));
  return {restaurant:restDTO(r,p),dishes:ds.map(d=>({...dishDTO(d,p),ineligible_reasons:issues(d,p,f)})),count:ds.length};}
 cart(id){const p=this.profile(id),c=this.db.prepare('SELECT * FROM carts WHERE user_id=?').get(id);
  const items=this.db.prepare('SELECT * FROM cart_items WHERE user_id=? ORDER BY dish_id').all(id).map(x=>{const d=D.get(x.dish_id),r=R.get(d.restaurant_id);return {...dishDTO(d,p),dish_id:d.id,restaurant_name:r.name,restaurant_open:r.is_open,quantity:x.quantity,line_total:d.price*x.quantity,ineligible_reasons:issues(d,p)};});
  const subtotal=items.reduce((n,i)=>n+i.line_total,0), eta=items.length?Math.max(...items.map(i=>i.eta_minutes)):null;
  return {items,subtotal,delivery_fee:0,total:subtotal,currency:'INR',eta_minutes:eta,version:c.version,max_total:c.max_total,default_budget:p.budget,above_default_budget:subtotal>p.budget,requires_additional_confirmation:subtotal>2000}; }
 add(id,f){return this.tx(()=>{const p=this.profile(id),d=D.get(f.dish_id),action=f.action??'add';
  if(!['add','set','remove'].includes(action))fail('INVALID_ACTION','Invalid cart action.');
  if(!d)fail('DISH_NOT_FOUND','Unknown dish ID.',404);
  const old=this.db.prepare('SELECT quantity FROM cart_items WHERE user_id=? AND dish_id=?').get(id,d.id)?.quantity??0;
  const qty=action==='remove'?0:action==='set'?Number(f.quantity??1):old+Number(f.quantity??1);
  if(!Number.isInteger(qty)||qty<0||qty>99||action==='add'&&Number(f.quantity??1)<1)fail('INVALID_QUANTITY','Quantity must be a whole number from 1–99 (set 0 to remove).');
  if(qty>0){
   const r=R.get(d.restaurant_id);if(r.city!==p.city)fail('WRONG_CITY','Dish is not available in your city.');
   if(!r.is_open)fail('RESTAURANT_CLOSED','This restaurant is closed.');
   const violations=issues(d,p,{exclude_allergens:f.exclude_allergens??[],diet:f.diet});if(violations.length)fail('SAFETY_BLOCKED','Dish conflicts with your diet or allergens.',409,{violations});
   if(f.max_eta_minutes!=null&&deliveryEta(d,p)>f.max_eta_minutes)fail('ETA_EXCEEDED','Dish cannot meet the requested ETA.');
   if(f.replace_dish_id&&f.replace_dish_id!==d.id)this.db.prepare('DELETE FROM cart_items WHERE user_id=? AND dish_id=?').run(id,f.replace_dish_id);
   this.db.prepare('INSERT INTO cart_items VALUES (?,?,?) ON CONFLICT(user_id,dish_id) DO UPDATE SET quantity=excluded.quantity').run(id,d.id,qty);
  }else this.db.prepare('DELETE FROM cart_items WHERE user_id=? AND dish_id=?').run(id,d.id);
  const c=this.cart(id),cap=f.max_total??f.budget??c.max_total;
  if(cap!=null&&(!Number.isFinite(cap)||cap<1))fail('INVALID_BUDGET','Budget must be positive.');
  if(cap!=null&&c.total>cap)fail('BUDGET_EXCEEDED','Cart would exceed the explicit spending limit.',409,{total:c.total,max_total:cap});
  this.db.prepare('UPDATE carts SET version=version+1,max_total=? WHERE user_id=?').run(c.items.length?cap??null:null,id);return this.cart(id);
 });}
 assertCart(id){const c=this.cart(id);if(!c.items.length)fail('EMPTY_CART','Your cart is empty.');if(c.items.some(i=>!i.restaurant_open))fail('RESTAURANT_CLOSED','A restaurant in this cart is closed.');if(c.items.some(i=>i.ineligible_reasons.length))fail('SAFETY_BLOCKED','Cart contains an incompatible dish.',409);if(c.max_total!=null&&c.total>c.max_total)fail('BUDGET_EXCEEDED','Cart exceeds its spending limit.',409);return c;}
 preview(id){return this.tx(()=>{const c=this.assertCart(id), confirmation_id=randomBytes(24).toString('base64url'),expires_at=Date.now()+5*60*1000;
  const pv=this.db.prepare('SELECT profile_version FROM users WHERE id=?').get(id).profile_version;
  this.db.prepare('UPDATE confirmations SET used=1 WHERE user_id=? AND used=0').run(id);
  this.db.prepare('INSERT INTO confirmations VALUES (?,?,?,?,?,?,0)').run(confirmation_id,id,c.version,pv,c.total,expires_at);
  return {...c,confirmation_id,expires_at,requires_confirmation:true,requires_additional_confirmation:c.total>2000,notice:c.total>2000?'High-value order: obtain a second explicit confirmation before placing.':'Review cart and obtain explicit user approval before placing.'};
 });}
 place(id,f){return this.tx(()=>{const conf=this.db.prepare('SELECT * FROM confirmations WHERE id=? AND user_id=?').get(f.confirmation_id,id);
  if(!conf||conf.used||conf.expires<=Date.now())fail('INVALID_CONFIRMATION','A valid, unused, unexpired preview confirmation is required.',409);
  const c=this.assertCart(id),pv=this.db.prepare('SELECT profile_version FROM users WHERE id=?').get(id).profile_version;
  if(c.version!==conf.cart_version||pv!==conf.profile_version||c.total!==conf.total)fail('STALE_CONFIRMATION','The cart or profile changed; preview again.',409);
  if(c.total>2000&&!(f.confirm_high_total===true||f.acknowledge_high_total===true))fail('HIGH_VALUE_CONFIRMATION_REQUIRED','Obtain a second explicit approval for this order over ₹2,000.',409,{total:c.total});
  const order_id='TG-'+randomBytes(6).toString('hex').toUpperCase(), created=Date.now(),snapshot={...c,address:this.profile(id).address};
  this.db.prepare('INSERT INTO orders VALUES (?,?,?,?,0)').run(order_id,id,JSON.stringify(snapshot),created);
  this.db.prepare('UPDATE confirmations SET used=1 WHERE id=?').run(conf.id);
  this.db.prepare('DELETE FROM cart_items WHERE user_id=?').run(id);
  this.db.prepare('UPDATE carts SET version=version+1,max_total=NULL WHERE user_id=?').run(id);
  return this.track(id,{order_id});
 });}
 track(id,{order_id}={}){const row=order_id?this.db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(order_id,id):this.db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created DESC LIMIT 1').get(id);if(!row)fail('ORDER_NOT_FOUND','Order not found.',404);
  const step=Math.min(4,Math.floor((Date.now()-row.created)/Number(process.env.ORDER_STEP_MS??12000)));
  const status=row.cancelled?'CANCELLED':STATUS[step];
  return {order_id:row.id,status,created_at:row.created,cart:JSON.parse(row.snapshot),timeline:STATUS.map((s,i)=>({status:s,complete:!row.cancelled&&i<=step})),simulated:true};
 }
 cancel(id,{order_id}={}){return this.tx(()=>{const o=this.track(id,{order_id});if(o.status==='CANCELLED')return o;if(!['PLACED','ACCEPTED','PREPARING'].includes(o.status))fail('CANNOT_CANCEL','Order is already out for delivery or delivered.',409);this.db.prepare('UPDATE orders SET cancelled=1 WHERE id=? AND user_id=?').run(o.order_id,id);return this.track(id,{order_id:o.order_id});});}
 orders(id){return this.db.prepare('SELECT id FROM orders WHERE user_id=? ORDER BY created DESC LIMIT 30').all(id).map(o=>this.track(id,{order_id:o.id}));}
 getChat(id){return JSON.parse(this.db.prepare('SELECT state FROM chat_state WHERE user_id=?').get(id)?.state??'{}');}
 setChat(id,state){this.db.prepare('INSERT INTO chat_state VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET state=excluded.state').run(id,JSON.stringify(state));}
 invoke(id,name,args={}){const methods={search_restaurants:'search',get_menu:'menu',add_to_cart:'add',view_cart:'cart',preview_order:'preview',place_order:'place',track_order:'track',cancel_order:'cancel'};if(!methods[name])fail('UNKNOWN_TOOL','Unknown tool.');return this[methods[name]](id,args);}
}
