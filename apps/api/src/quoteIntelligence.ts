type Quote = {supplier:string; version:number; digest:string; totalMist:string; expired:boolean};

export function quoteIntelligence(rfq:string,quotes:Quote[]) {
  const current=quotes.filter(quote=>!quote.expired);
  const sources=current.map(({supplier,version,digest})=>({rfq,supplier,version,digest}));
  if(current.length<2)return {kind:'MISSING_INFORMATION',sources,
    finding:'Price comparison requires two current supplier quotations.',
    recommendation:'Review the response deadline and outstanding invitations.'};
  const amounts=current.map(quote=>BigInt(quote.totalMist));
  const lowest=amounts.reduce((a,b)=>a<b?a:b);
  const highest=amounts.reduce((a,b)=>a>b?a:b);
  const spread=highest-lowest;
  return {kind:'RECORDED_FACT',sources,spreadMist:String(spread),
    finding:spread===0n?'All current quotations have the same total.':
      'Current quotation totals differ by '+spread+' MIST.',
    recommendation:'Compare line specifications, qualification evidence and delivery terms before selecting a supplier.'};
}
