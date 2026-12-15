import fetch from "node-fetch";
import { createHmac } from "node:crypto";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

function getToken({
  url,
  date,
  secret,
}: {
  url: string;
  date: string;
  secret: string;
}) {
  const { pathname } = new URL(url);
  const content = [date, pathname].join("\n");
  const hmac = createHmac("sha256", secret);
  hmac.update(content, "utf-8");
  return `HMAC ${hmac.digest("base64")}`;
}

export function createHmacClient(secret: string) {
  async function hmacRequest({
    url,
    method,
    data,
  }: {
    url: string;
    method: "GET" | "POST";
    data?: Json;
  }) {
    const date = new Date().toUTCString();
    const token = getToken({ url, date, secret });

    const request = {
      headers: {
        "Content-Type": "application/json",
        "X-Gu-Tools-HMAC-Date": date,
        "X-Gu-Tools-HMAC-Token": token,
        "X-Gu-Tools-Service-Name": "pinboard-grid-bridge-lambda",
      },
      method,
      body: data ? JSON.stringify(data) : undefined,
    };

    console.log({ message: `Making ${method} request to ${url}`, data });

    return fetch(url, request);
  }

  async function hmacPost({
    url,
    data,
  }: {
    url: string;
    data: Json;
  }) {
    return hmacRequest({ url, method: "POST", data });
  }

  async function hmacGet({ url }: { url: string }) {
    return hmacRequest({ url, method: "GET" });
  }

  return { hmacGet, hmacPost };
}

export type HmacClient = ReturnType<typeof createHmacClient>;
