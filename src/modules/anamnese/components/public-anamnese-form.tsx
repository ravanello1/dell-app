"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Check, ShieldCheck } from "lucide-react";
import { Button } from "@/ui/button";
import { Card, CardBody, CardHeader } from "@/ui/card";
import { Field, Textarea } from "@/ui/field";
import {
  initialAnswerState,
  missingAnswers,
  toAnswersInput,
  type AnswerState,
} from "../anamnese.answers";
import {
  clearLocalDraft,
  readLocalDraft,
  writeLocalDraft,
  type LocalDraft,
} from "../anamnese.local-draft";
import { CLIENT_DECLARATION, procedureLabels } from "../anamnese.questions";
import { submitPublicAnamneseAction } from "../anamnese.public.actions";
import type { PublicAnamneseDto } from "../anamnese.dto";
import { goToQuestion, QuestionGroups } from "./question-groups";
import { SignaturePad, type SignaturePadHandle } from "./signature-pad";

/**
 * Formulário que a cliente preenche pelo link, sem login. Igual em espírito ao
 * formulário interno, mas enxuto: só as perguntas, uma assinatura (a dela) e um
 * botão de enviar. A profissional contra-assina depois, no studio.
 */

const noSubscription = () => () => {};

/**
 * O rascunho mora no aparelho, então só existe depois que a página hidrata. A
 * `key` remonta o formulário nesse momento, já com o que estava guardado.
 */
export function PublicAnamneseForm({ token, data }: { token: string; data: PublicAnamneseDto }) {
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  return (
    <FillableForm
      key={hydrated ? "aparelho" : "servidor"}
      token={token}
      data={data}
      canRestore={hydrated}
    />
  );
}

function FillableForm({
  token,
  data,
  canRestore,
}: {
  token: string;
  data: PublicAnamneseDto;
  canRestore: boolean;
}) {
  const [restored] = useState<LocalDraft | null>(() =>
    canRestore
      ? readLocalDraft(token, initialAnswerState(data.procedure, data.answers))
      : null,
  );
  const [answers, setAnswers] = useState<AnswerState>(
    () => restored?.answers ?? initialAnswerState(data.procedure, data.answers),
  );
  const [observations, setObservations] = useState(
    restored?.observations ?? data.observations ?? "",
  );
  const [touched, setTouched] = useState(false);
  const [unsigned, setUnsigned] = useState(true);
  const [triedToSend, setTriedToSend] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const pad = useRef<SignaturePadHandle>(null);

  const total = Object.keys(answers).length;
  const missing = missingAnswers(data.procedure, toAnswersInput(answers));

  // Guarda a cada mudança: trocar de app no meio não pode custar as respostas.
  useEffect(() => {
    if (touched && !done) writeLocalDraft(token, { answers, observations });
  }, [token, answers, observations, touched, done]);

  function handleAnswer(id: string, patch: Partial<AnswerState[string]>) {
    setTouched(true);
    setAnswers((prev) => ({ ...prev, [id]: { ...prev[id]!, ...patch } }));
  }

  async function handleSubmit() {
    // O botão fica sempre ativo e leva até o que falta. Desabilitado, ele não
    // explicava por que não funcionava.
    setTriedToSend(true);
    if (missing[0]) {
      goToQuestion(missing[0]);
      toast.error(
        missing.length === 1
          ? "Falta responder 1 pergunta."
          : `Falta responder ${missing.length} perguntas.`,
      );
      return;
    }

    const signature = pad.current?.toDataURL();
    if (!signature) {
      pad.current?.scrollIntoView();
      toast.error("Falta a sua assinatura.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await submitPublicAnamneseAction(token, {
        answers: toAnswersInput(answers),
        observations: observations.trim() || null,
        clientSignature: signature,
      });
      if (result.ok) {
        clearLocalDraft(token);
        setDone(true);
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        toast.error(result.error);
      }
    } catch {
      toast.error("Não foi possível enviar agora. Suas respostas continuam aqui: tente de novo.");
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <div className="rounded-(--radius-card) border border-line bg-surface p-6 text-center shadow-(--shadow-card)">
        <span className="mx-auto flex size-14 items-center justify-center rounded-full border border-success/25 bg-success-soft text-success">
          <ShieldCheck className="size-6" aria-hidden />
        </span>
        <h2 className="mt-4 text-lg font-medium text-ink-900">Ficha enviada, {data.clientFirstName}!</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-600">
          Suas respostas e sua assinatura já estão com o studio. Você não precisa assinar mais
          nada. Se alguma resposta mudar até o dia do atendimento, avise o studio. Obrigada! 💛
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-(--radius-card) border border-gold-200 bg-gold-50/50 p-4 text-center">
        <p className="text-sm text-ink-700">
          Olá, <span className="font-medium">{data.clientFirstName}</span>! Responda com atenção —
          é o que mantém o seu atendimento de{" "}
          <span className="font-medium">{procedureLabels[data.procedure]}</span> seguro.
        </p>
        {restored && (
          <p className="mt-2 text-sm text-ink-600">
            Recuperamos o que você já tinha respondido neste aparelho. Falta conferir e assinar.
          </p>
        )}
      </div>

      <QuestionGroups
        procedure={data.procedure}
        answers={answers}
        onChange={handleAnswer}
        highlightMissing={triedToSend}
      />

      <Card>
        <CardHeader title="Observações" description="Algo mais que a profissional deva saber?" />
        <CardBody>
          <Field label="Anotações">
            <Textarea
              value={observations}
              onChange={(e) => {
                setTouched(true);
                setObservations(e.target.value);
              }}
              rows={3}
              maxLength={2000}
              placeholder="Opcional"
            />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Declaração e assinatura" />
        <CardBody className="flex flex-col gap-4">
          <p className="rounded-(--radius-field) bg-surface-muted p-3 text-xs leading-relaxed text-ink-600">
            {CLIENT_DECLARATION}
          </p>
          <SignaturePad ref={pad} label="Sua assinatura" onChangeEmpty={setUnsigned} />
        </CardBody>
      </Card>

      <div className="sticky bottom-3 flex items-center justify-between gap-3 rounded-(--radius-card) border border-line bg-surface/95 p-3 shadow-(--shadow-card) backdrop-blur-md">
        <p className="text-xs text-ink-600" aria-live="polite">
          {missing.length > 0
            ? `${total - missing.length} de ${total} respondidas`
            : unsigned
              ? "Tudo respondido. Falta assinar."
              : "Tudo pronto para enviar."}
        </p>
        <Button onClick={handleSubmit} loading={submitting}>
          <Check className="size-4" aria-hidden />
          Enviar ficha
        </Button>
      </div>
    </div>
  );
}
