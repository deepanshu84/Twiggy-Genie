import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {Commerce} from '../src/commerce.js';
import {createApp} from '../src/server.js';
test('real remote MCP SDK client: auth, list typed tools, safe cart + preview + place + track',async()=>{
 const app=createApp(new Commerce(':memory:')),server=app.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
 const client=new Client({name:'integration-test',version:'1.0.0'});let transport;
 try{
  const unauth=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(unauth.status,401);
  const auth=await fetch(base+'/api/eval/token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({diet:'veg',allergens:['peanut'],city:'Bengaluru',budget:500})}).then(r=>r.json());assert.ok(auth.token);
  transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+auth.token}}});await client.connect(transport);
  const list=await client.listTools();assert.equal(list.tools.length,8);for(const tool of list.tools)assert.ok(tool.inputSchema&&tool.outputSchema);
  const call=async(name,args)=>client.callTool({name,arguments:args});
  const search=await call('search_restaurants',{max_price:300,max_eta_minutes:30,min_spice:3});assert.ok(!search.isError);const d=search.structuredContent.restaurants[0].matching_dishes[0];assert.ok(d.price<=300);
  const menu=await call('get_menu',{restaurant_id:d.restaurant_id});assert.ok(menu.structuredContent.dishes.some(x=>x.id===d.id));
  const before=await call('place_order',{confirmation_id:'fake'});assert.equal(before.isError,true);
  const add=await call('add_to_cart',{dish_id:d.id,quantity:1,max_total:300});assert.equal(add.structuredContent.total,d.price);
  const preview=await call('preview_order',{});assert.ok(preview.structuredContent.confirmation_id);
  const place=await call('place_order',{confirmation_id:preview.structuredContent.confirmation_id});assert.equal(place.structuredContent.status,'PLACED');
  const track=await call('track_order',{order_id:place.structuredContent.order_id});assert.equal(track.structuredContent.status,'PLACED');
  const replay=await call('place_order',{confirmation_id:preview.structuredContent.confirmation_id});assert.equal(replay.isError,true);
  const cancel=await call('cancel_order',{order_id:place.structuredContent.order_id});assert.equal(cancel.structuredContent.status,'CANCELLED');
 }finally{await client.close().catch(()=>{});server.closeAllConnections();await new Promise(r=>server.close(r));}
});
