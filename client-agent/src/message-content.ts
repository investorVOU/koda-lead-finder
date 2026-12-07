import type {Profile} from "./config.js";
import * as cheerio from "cheerio";
export function readableHtml(html:string) {
  const $=cheerio.load(html);$("script,style,head,noscript").remove();$("p,div,li,br,tr").append("\n");
  return $.root().text().replace(/[ \t]+/g," ").replace(/\n{3,}/g,"\n\n").trim();
}
export function senderFooter(body:string,p:Profile) {
  const parts=[p.name,p.businessName,p.postalAddress].filter(Boolean);
  return parts.every(part=>body.includes(part)) ? body : `${body.trim()}\n\n${parts.join("\n")}`;
}
