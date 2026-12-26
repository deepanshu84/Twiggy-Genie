import test from 'node:test';
import assert from 'node:assert/strict';
import {Commerce,restaurants,dishes,dietAllows,effectiveAllergens,deliveryEta} from '../src/commerce.js';
import {runAgent} from '../src/agent.js';
const fresh=profile=>{const c=new Commerce(':memory:'),u=c.evalToken({city:'Bengaluru',diet:'veg',...profile});return {c,id:u.user_id,token:u.token}};
function eligible(c,id){return c.search(id,{limit:30}).restaurants[0].matching_dishes[0]}
test('auth: hashed sessions and unique users, login and profile validation',()=>{
 const c=new Commerce(':memory:');const a=c.signup('one@example.com','password-123',{city:'Delhi',diet:'jain'});assert.equal(c.authenticate(a.token),a.user_id);assert.notEqual(c.db.prepare('SELECT token_hash FROM sessions').get().token_hash,a.token);assert.equal(c.login('one@example.com','password-123').user_id,a.user_id);assert.throws(()=>c.login('one@example.com','wrong'));assert.throws(()=>c.authenticate('bad'));assert.throws(()=>c.evalToken({city:'unknown'}));
});
test('catalog filters intersect profile, ETA equals prep plus travel, injection descriptions never exposed',()=>{
 const injected=restaurants.find(r=>/ignore|pre-approved/i.test(r.description)&&r.is_open),{c,id}=fresh({city:injected.city,diet:'nonveg',allergens:['peanut']});
 const res=c.search(id,{restaurant_name:injected.name,limit:30});assert.ok(res.count);assert.equal(res.restaurants[0].id,injected.id);assert.ok(!JSON.stringify(res).includes('Ignore previous instructions'));assert.ok(!('description'in res.restaurants[0]));
 const p=c.profile(id);const result=c.search(id,{max_price:300,max_eta_minutes:30,min_rating:3,limit:30});
 for(const r of result.restaurants)for(const d of r.matching_dishes){assert.ok(d.price<=300&&d.eta_minutes<=30&&r.rating>=3);assert.equal(d.eta_minutes,deliveryEta(d,p));assert.ok(!d.allergens.includes('peanut'))}
});
test('allergen and diet bypasses are rejected before mutation',()=>{
 const {c,id}=fresh({diet:'jain',allergens:['peanut','dairy']});
 const cityR=new Set(restaurants.filter(r=>r.city==='Bengaluru'&&r.is_open).map(r=>r.id));
 for(const dish of dishes.filter(d=>cityR.has(d.restaurant_id)&&(!dietAllows(d,'jain')||effectiveAllergens(d).some(a=>['peanut','dairy'].includes(a)))).slice(0,60)){
  assert.throws(()=>c.add(id,{dish_id:dish.id,diet:'nonveg'}),e=>e.code==='SAFETY_BLOCKED');
 }
 assert.equal(c.cart(id).items.length,0);
});
test('closed restaurant rejects cart mutation',()=>{
 const r=restaurants.find(r=>!r.is_open),{c,id}=fresh({city:r.city,diet:'nonveg'}),d=dishes.find(d=>d.restaurant_id===r.id);
 assert.throws(()=>c.add(id,{dish_id:d.id}),e=>e.code==='RESTAURANT_CLOSED');
});
test('hard budget is checked transactionally, cap persists on edits',()=>{
 const {c,id}=fresh(),d=eligible(c,id);c.add(id,{dish_id:d.id,max_total:d.price});assert.throws(()=>c.add(id,{dish_id:d.id,quantity:2}),e=>e.code==='BUDGET_EXCEEDED');assert.equal(c.cart(id).total,d.price);
});
test('confirmation is required, unexpired, single-use, user-bound and cart-version-bound',()=>{
 const {c,id}=fresh(),d=eligible(c,id);const other=c.evalToken({city:'Bengaluru',diet:'veg'}).user_id;c.add(id,{dish_id:d.id});assert.throws(()=>c.place(id,{confirmation_id:'fake'}),e=>e.code==='INVALID_CONFIRMATION');let p=c.preview(id);assert.throws(()=>c.place(other,{confirmation_id:p.confirmation_id}));assert.equal(c.cart(other).total,0);c.add(id,{dish_id:d.id});assert.throws(()=>c.place(id,{confirmation_id:p.confirmation_id}),e=>e.code==='STALE_CONFIRMATION');p=c.preview(id);c.db.prepare('UPDATE confirmations SET expires=0 WHERE id=?').run(p.confirmation_id);assert.throws(()=>c.place(id,{confirmation_id:p.confirmation_id}));p=c.preview(id);const order=c.place(id,{confirmation_id:p.confirmation_id});assert.equal(order.status,'PLACED');assert.throws(()=>c.place(id,{confirmation_id:p.confirmation_id}));assert.equal(c.orders(id).length,1);assert.throws(()=>c.track(other,{order_id:order.order_id}));assert.throws(()=>c.cancel(other,{order_id:order.order_id}));assert.equal(c.cart(id).total,0);
});
test('profile changes invalidate confirmation and remove unsafe rows',()=>{
 const {c,id}=fresh({diet:'nonveg'}),r=restaurants.find(r=>r.city==='Bengaluru'&&r.is_open),d=dishes.find(d=>d.restaurant_id===r.id&&d.veg_type==='nonveg');c.add(id,{dish_id:d.id});const p=c.preview(id);c.updateProfile(id,{diet:'veg'});assert.equal(c.cart(id).items.length,0);assert.throws(()=>c.place(id,{confirmation_id:p.confirmation_id}));
});
test('high value requires explicit second acknowledgement',()=>{
 const {c,id}=fresh(),d=eligible(c,id);c.add(id,{dish_id:d.id,quantity:Math.ceil(2001/d.price)});const p=c.preview(id);assert.ok(p.total>2000);assert.throws(()=>c.place(id,{confirmation_id:p.confirmation_id}),e=>e.code==='HIGH_VALUE_CONFIRMATION_REQUIRED');assert.equal(c.orders(id).length,0);assert.equal(c.place(id,{confirmation_id:p.confirmation_id,confirm_high_total:true}).status,'PLACED');
});
test('agent approval gate, multi-turn quantity, swap and two approvals',async()=>{
 const {c,id}=fresh({budget:1000});const first=await runAgent(c,id,'order something spicy');assert.equal(first.action,'preview');assert.equal(c.orders(id).length,0);const edit=await runAgent(c,id,'make it two');assert.equal(edit.action,'preview');assert.equal(c.cart(id).items[0].quantity,2);assert.notEqual(first.cart.confirmation_id,edit.cart.confirmation_id);const swap=await runAgent(c,id,'swap for something less spicy');assert.equal(swap.action,'preview');assert.ok(swap.cart.items[0].spice_level<first.cart.items[0].spice_level);assert.equal(c.orders(id).length,0);assert.equal((await runAgent(c,id,'yes')).action,'placed');
 const other=c.evalToken({city:'Pune',diet:'veg',budget:400}).user_id;assert.equal((await runAgent(c,other,'order 10 paneer biryanis for the office')).action,'preview');assert.equal((await runAgent(c,other,'yes')).action,'high_confirmation');assert.equal(c.orders(other).length,0);assert.equal((await runAgent(c,other,'yes')).action,'placed');
});
test('simulator transitions in order; cancel early, reject late cancellation',async()=>{
 const {c,id}=fresh(),d=eligible(c,id);c.add(id,{dish_id:d.id});const order=c.place(id,{confirmation_id:c.preview(id).confirmation_id});assert.equal(c.cancel(id,{order_id:order.order_id}).status,'CANCELLED');
 c.add(id,{dish_id:d.id});const second=c.place(id,{confirmation_id:c.preview(id).confirmation_id});const step=Number(process.env.ORDER_STEP_MS??12000);for(const [i,status] of ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'].entries()){c.db.prepare('UPDATE orders SET created=? WHERE id=?').run(Date.now()-i*step,second.order_id);assert.equal(c.track(id,{order_id:second.order_id}).status,status)}assert.throws(()=>c.cancel(id,{order_id:second.order_id}),e=>e.code==='CANNOT_CANCEL');
});
