import { Pacs002, Pacs008 } from "./messages";

/** A fake receiving bank. The account number decides the answer, so demos and
 * tests are repeatable. */
export function bankBRespond(request: Pacs008): Pacs002 {
  const base = {
    MsgId: `BANKB-${request.MsgId}`,
    OrgnlMsgId: request.MsgId,
    OrgnlEndToEndId: request.EndToEndId,
  };
  if (request.CdtrAcct.startsWith("UNKNOWN")) {
    return { ...base, TxSts: "RJCT", StsRsnCd: "AC01" };
  }
  if (request.CdtrAcct.startsWith("CLOSED")) {
    return { ...base, TxSts: "RJCT", StsRsnCd: "AC04" };
  }
  return { ...base, TxSts: "ACSC" };
}
