// Preloaded only by the isolated Playwright server. Never send test calls to Paddle.
const original=globalThis.fetch;
let tx,sub;
const items=body=>body.items.map(({price_id,quantity})=>({price:{id:price_id},quantity}));
const end=new Date(Date.now()+28*86400000).toISOString();
globalThis.fetch=async(input,init)=>{
  if(!String(input).includes("paddle.com"))return original(input,init);
  const {hostname,pathname}=new URL(input);
  if(hostname!=="sandbox-api.paddle.com"||init.headers.Authorization!=="Bearer fixture")throw Error("Unexpected provider");
  const body=JSON.parse(init.body||"{}");
  if(pathname==="/transactions"){
    tx={id:"txn_fixture",status:"ready",checkout:{url:"https://checkout.example.test/fixture"},
      items:items(body),customer_id:null,subscription_id:null,custom_data:body.custom_data};
    sub={id:"sub_fixture",customer_id:"ctm_fixture",items:tx.items,status:"active",current_billing_period:{ends_at:end},
      scheduled_change:null,updated_at:new Date().toISOString()};
    return Response.json({data:tx});
  }
  if(pathname==="/transactions/txn_fixture"){
    if(body.status)tx.status=body.status;
    else if(tx.status==="ready")Object.assign(tx,{status:"completed",subscription_id:sub.id,customer_id:sub.customer_id});
    return Response.json({data:tx});
  }
  if(pathname.endsWith("/preview")){
    const amount=grand_total=>({details:{totals:{grand_total}}});
    return Response.json({data:{currency_code:"USD",immediate_transaction:amount("500"),next_transaction:amount("4500")}});
  }
  if(pathname.endsWith("/cancel"))sub.scheduled_change={action:"cancel",effective_at:end};
  if(pathname.endsWith("/update-payment-method-transaction"))return Response.json({data:tx});
  if(body.items)sub.items=items(body);
  if(body.scheduled_change===null)sub.scheduled_change=null;
  return Response.json({data:sub});
};
