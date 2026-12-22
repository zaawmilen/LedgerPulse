// Simplified JSON versions of two ISO 20022 messages. Field names follow the
// standard; real messages are XML with many more required fields.

/** pacs.008: customer credit transfer between banks. */
export interface Pacs008 {
  MsgId: string;
  EndToEndId: string;
  IntrBkSttlmAmt: { Ccy: string; value: string };
  CdtrAcct: string;
}

/** pacs.002: payment status report. */
export interface Pacs002 {
  MsgId: string;
  OrgnlMsgId: string; // our payment id
  OrgnlEndToEndId: string;
  TxSts: "ACSC" | "RJCT"; // settled | rejected
  StsRsnCd?: string; // e.g. AC01 incorrect account, AC04 closed account
}
