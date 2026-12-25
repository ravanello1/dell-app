import type { AnswersInput } from "./anamnese.dto";
import { anamneseQuestionById, groupsForProcedure, needsAttention } from "./anamnese.questions";
import type { AnamneseProcedure } from "./anamnese.schema";

/**
 * Respostas em edição, compartilhadas pelo formulário da cliente e o do studio.
 *
 * `value: null` significa "ainda não respondida". A distinção é o ponto deste
 * arquivo: numa ficha de saúde, silêncio não pode virar "não". Uma pergunta sem
 * resposta fica fora do que é enviado, e o servidor recusa a assinatura
 * enquanto faltar alguma.
 */
export type AnswerState = Record<string, { value: boolean | null; detail: string }>;

/** Todas as perguntas do procedimento, com o que já estiver respondido. */
export function initialAnswerState(
  procedure: AnamneseProcedure,
  saved: AnswersInput,
): AnswerState {
  const state: AnswerState = {};
  for (const group of groupsForProcedure(procedure)) {
    for (const question of group.questions) {
      const answer = saved[question.id];
      state[question.id] = { value: answer?.value ?? null, detail: answer?.detail ?? "" };
    }
  }
  return state;
}

/** O que vai para o servidor: só o que foi respondido. O detalhe acompanha
 *  apenas o "sim" — quem volta para "não" não quer mandar o texto antigo. */
export function toAnswersInput(state: AnswerState): AnswersInput {
  const out: AnswersInput = {};
  for (const [id, answer] of Object.entries(state)) {
    if (answer.value === null) continue;
    out[id] = { value: answer.value, detail: answer.value ? answer.detail.trim() : "" };
  }
  return out;
}

/** Ids das perguntas do procedimento que ainda não têm resposta, em ordem. */
export function missingAnswers(procedure: AnamneseProcedure, answers: AnswersInput): string[] {
  return groupsForProcedure(procedure)
    .flatMap((group) => group.questions)
    .filter((question) => answers[question.id] === undefined)
    .map((question) => question.id);
}

/** Quantas respostas pedem atenção de quem vai atender. */
export function countAttention(answers: AnswersInput): number {
  return Object.entries(answers).filter(([id, answer]) => {
    const question = anamneseQuestionById.get(id);
    return question !== undefined && needsAttention(question, answer);
  }).length;
}
