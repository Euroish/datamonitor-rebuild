import { afterEach, expect, it, vi } from "vitest";
import { pricePlan, QuoteChanged, startExploration } from "./CollectionQuote";
import { livePlan } from "./discoveryScope";

afterEach(() => vi.unstubAllGlobals());

it.each(["7.500000", "8.000000"])("requires a matching signed quote before approving a new keyword at %s USD", async maximum => {
  const target = { platform:"reddit",type:"search",value:"open source" };
  const base = { resolvedTarget:target, estimate:{requests:6},blockers:[],restrictions:[] };
  const calls:string[] = [];
  let approval: RequestInit | undefined;
  vi.stubGlobal("fetch",async (url:string, request:RequestInit) => {
    const action = url.split("/").at(-1)!;
    calls.push(action);
    if (action === "preview") return Response.json(JSON.parse(String(request.body)).sourceId
      ? {...base,executable:true,matchedSource:{id:"source",provider:"kaix"},quoteId:"signed",
          purchase:{maximum,unit:"USD",sourceRevision:1,approval:"batch"}}
      : {...base,executable:false,requiresPreparation:true,purchase:{maximum:"7.500000",unit:"USD"}});
    if (action === "prepare-source") return Response.json({sourceId:"source",sourceRevision:1});
    approval = request;
    return Response.json({jobId:"job"});
  });
  const plan = await pricePlan(livePlan(target.value,"reddit",7,1000,false,Date.now()),0);
  expect(calls).toEqual(["preview"]);
  const result = startExploration(plan,0);
  if (maximum === "8.000000") {
    await expect(result).rejects.toThrow(QuoteChanged);
    expect(calls).toEqual(["preview","prepare-source","preview"]);
  } else {
    await expect(result).resolves.toMatchObject({jobId:"job"});
    expect(calls).toEqual(["preview","prepare-source","preview","approve-once"]);
    expect(new Headers(approval?.headers).get("Idempotency-Key")).toBe(plan.idempotencyKey);
    expect(JSON.parse(String(approval?.body))).toMatchObject({quoteId:"signed",maximumStarts:6,maximumUsd:maximum,sourceId:"source"});
  }
});
