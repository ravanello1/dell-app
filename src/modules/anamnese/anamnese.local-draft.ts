import type { AnswerState } from "./anamnese.answers";
import { PUBLIC_LINK_TTL_DAYS } from "./anamnese.questions";

/**
 * Rascunho da cliente, guardado só no aparelho dela.
 *
 * Quem preenche pelo link costuma sair para responder uma mensagem e voltar; sem
 * isto, recarregar a página apagava tudo. Fica no aparelho, e não no servidor,
 * porque é dado de saúde que ela ainda não decidiu enviar. Some no envio e é
 * ignorado depois que o link vence. A assinatura não entra: quem volta assina de
 * novo, vendo as respostas.
 */

export interface LocalDraft {
  answers: AnswerState;
  observations: string;
}

const MAX_AGE_MS = PUBLIC_LINK_TTL_DAYS * 24 * 60 * 60 * 1000;

/** Só o fim do token: identifica a ficha sem deixar o link inteiro guardado. */
function storageKey(token: string): string {
  return `dell-anamnese:${token.slice(-12)}`;
}

export function serializeDraft(draft: LocalDraft, now: number): string {
  return JSON.stringify({ savedAt: now, ...draft });
}

/** Junta o que estava guardado às perguntas atuais. Qualquer coisa estranha
 *  (JSON quebrado, pergunta aposentada, prazo vencido) é descartada. */
export function restoreDraft(raw: string | null, base: AnswerState, now: number): LocalDraft | null {
  if (!raw) return null;

  let saved: { savedAt?: unknown; answers?: unknown; observations?: unknown };
  try {
    saved = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof saved?.savedAt !== "number" || now - saved.savedAt > MAX_AGE_MS) return null;
  if (typeof saved.answers !== "object" || saved.answers === null) return null;

  const answers: AnswerState = { ...base };
  for (const [id, value] of Object.entries(saved.answers as Record<string, unknown>)) {
    if (!(id in base) || typeof value !== "object" || value === null) continue;
    const answer = value as { value?: unknown; detail?: unknown };
    if (typeof answer.value !== "boolean") continue;
    answers[id] = {
      value: answer.value,
      detail: typeof answer.detail === "string" ? answer.detail : "",
    };
  }

  return {
    answers,
    observations: typeof saved.observations === "string" ? saved.observations : "",
  };
}

// Navegação anônima e armazenamento cheio lançam exceção. Perder o rascunho é
// aceitável; impedir a cliente de preencher, não.

export function readLocalDraft(token: string, base: AnswerState): LocalDraft | null {
  try {
    const key = storageKey(token);
    const raw = window.localStorage.getItem(key);
    const draft = restoreDraft(raw, base, Date.now());
    // Vencido ou ilegível: não há por que deixar dado de saúde no aparelho.
    if (raw && !draft) window.localStorage.removeItem(key);
    return draft;
  } catch {
    return null;
  }
}

export function writeLocalDraft(token: string, draft: LocalDraft): void {
  try {
    window.localStorage.setItem(storageKey(token), serializeDraft(draft, Date.now()));
  } catch {
    // Sem armazenamento: segue sem rascunho.
  }
}

export function clearLocalDraft(token: string): void {
  try {
    window.localStorage.removeItem(storageKey(token));
  } catch {
    // Nada guardado, nada a apagar.
  }
}
