import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/core/config/env";
import { PUBLIC_LINK_TTL_DAYS } from "./anamnese.questions";

/**
 * Token do link público de anamnese.
 *
 * É derivado da ficha com HMAC-SHA256 e o segredo do servidor: 256 bits que
 * ninguém adivinha sem o segredo, mas que o studio consegue refazer. Reenviar o
 * link devolve sempre o MESMO endereço — com um token sorteado a cada envio, o
 * segundo toque em "Enviar por WhatsApp" matava o link que a cliente já tinha.
 *
 * No banco guardamos só o hash. O token cru só existe na URL enviada à cliente,
 * então um vazamento do banco não entrega nenhum link utilizável.
 */

/** Token e hash do link de uma ficha. O prefixo separa este uso do segredo dos
 *  demais (a sessão assina com a mesma chave). */
export function anamneseLinkToken(formId: string): { token: string; hash: string } {
  const token = createHmac("sha256", env.AUTH_SECRET)
    .update(`anamnese-link:v1:${formId}`)
    .digest("base64url");
  return { token, hash: hashAnamneseToken(token) };
}

export function hashAnamneseToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Comparação em tempo constante — não vaza, pela demora, quantos caracteres
 *  do hash bateram. Aqui é acessório (o lookup é por igualdade no banco), mas
 *  fica disponível para comparações em memória. */
export function tokensMatch(hashA: string, hashB: string): boolean {
  const a = Buffer.from(hashA);
  const b = Buffer.from(hashB);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Validade padrão do link, em milissegundos. */
export const PUBLIC_LINK_TTL_MS = PUBLIC_LINK_TTL_DAYS * 24 * 60 * 60 * 1000;
