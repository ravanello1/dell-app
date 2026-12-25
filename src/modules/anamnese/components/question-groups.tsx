"use client";

import { Check, X } from "lucide-react";
import { cn } from "@/core/utils/cn";
import { Card, CardBody, CardHeader } from "@/ui/card";
import type { AnswerState } from "../anamnese.answers";
import { groupsForProcedure, needsAttention } from "../anamnese.questions";
import type { AnamneseProcedure } from "../anamnese.schema";

/**
 * O questionário, igual para a cliente (pelo link) e para o studio.
 *
 * Toda pergunta começa sem resposta. Com `highlightMissing`, as que faltam
 * ficam marcadas — é o estado depois de tentar assinar com algo em branco.
 * Sem `onChange`, vira leitura: é como o studio confere o que a cliente assinou.
 */
export function QuestionGroups({
  procedure,
  answers,
  onChange,
  highlightMissing = false,
}: {
  procedure: AnamneseProcedure;
  answers: AnswerState;
  onChange?: (id: string, patch: Partial<AnswerState[string]>) => void;
  highlightMissing?: boolean;
}) {
  return groupsForProcedure(procedure).map((group) => (
    <Card key={group.id}>
      <CardHeader title={group.title} />
      <CardBody className="divide-y divide-line">
        {group.questions.map((question) => {
          const answer = answers[question.id]!;
          const attention = needsAttention(question, answer);
          const missing = highlightMissing && answer.value === null;

          return (
            <div
              key={question.id}
              id={questionElementId(question.id)}
              className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="text-sm text-ink-900">
                  {question.label}
                  {missing && (
                    <span className="mt-0.5 block text-xs font-medium text-danger">
                      Falta responder
                    </span>
                  )}
                </span>
                {onChange ? (
                  <YesNo
                    label={question.label}
                    value={answer.value}
                    attention={attention}
                    missing={missing}
                    onChange={(value) => onChange(question.id, { value })}
                  />
                ) : (
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold",
                      attention ? "bg-rose-100 text-rose-700" : "text-ink-600",
                    )}
                  >
                    {answer.value === null ? "sem resposta" : answer.value ? "SIM" : "NÃO"}
                  </span>
                )}
              </div>

              {answer.value &&
                question.wantsDetail &&
                (onChange ? (
                  <input
                    value={answer.detail}
                    onChange={(event) => onChange(question.id, { detail: event.target.value })}
                    placeholder={question.detailLabel ?? "Detalhe"}
                    aria-label={question.detailLabel ?? "Detalhe"}
                    maxLength={300}
                    className={cn(
                      "w-full rounded-(--radius-field) border border-line-strong bg-surface-muted",
                      "px-3 py-2 text-[16px] text-ink-900 placeholder:text-ink-400 sm:text-sm",
                      "focus:border-gold-500 focus:outline-none focus:ring-2 focus:ring-gold-200",
                    )}
                  />
                ) : (
                  answer.detail && <p className="text-sm text-ink-600">{answer.detail}</p>
                ))}
            </div>
          );
        })}
      </CardBody>
    </Card>
  ));
}

function questionElementId(id: string): string {
  return `pergunta-${id}`;
}

/** Leva a pessoa até a pergunta e põe o foco nela. */
export function goToQuestion(id: string): void {
  const element = document.getElementById(questionElementId(id));
  element?.scrollIntoView({ block: "center", behavior: "smooth" });
  element?.querySelector("button")?.focus({ preventScroll: true });
}

/** Alternador Não / Sim, sem escolha inicial. O rosa marca a resposta que pede
 *  atenção — quase sempre o "sim", mas no teste de toque é o "não". */
function YesNo({
  label,
  value,
  attention,
  missing,
  onChange,
}: {
  label: string;
  value: boolean | null;
  attention: boolean;
  missing: boolean;
  onChange: (value: boolean) => void;
}) {
  const selected = attention ? "bg-rose-600 text-white" : "bg-ink-900 text-white";
  const idle = "bg-surface text-ink-600 hover:bg-surface-muted";
  const base =
    "inline-flex min-h-11 items-center gap-1 px-3.5 text-sm font-medium transition-colors";

  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "inline-flex shrink-0 overflow-hidden rounded-(--radius-field) border",
        missing ? "border-danger" : "border-line-strong",
      )}
    >
      <button
        type="button"
        onClick={() => onChange(false)}
        aria-pressed={value === false}
        className={cn(base, value === false ? selected : idle)}
      >
        <X className="size-3.5" aria-hidden />
        Não
      </button>
      <button
        type="button"
        onClick={() => onChange(true)}
        aria-pressed={value === true}
        className={cn(base, "border-l border-line-strong", value === true ? selected : idle)}
      >
        <Check className="size-3.5" aria-hidden />
        Sim
      </button>
    </div>
  );
}
