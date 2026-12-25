"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, MessageCircle, RotateCcw, Save, ShieldCheck } from "lucide-react";
import { ApiError } from "@/core/api/client";
import { formatDateTime } from "@/core/utils/date";
import { Button } from "@/ui/button";
import { Card, CardBody, CardHeader } from "@/ui/card";
import { Field, Select, Textarea } from "@/ui/field";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  countAttention,
  initialAnswerState,
  missingAnswers,
  toAnswersInput,
  type AnswerState,
} from "../anamnese.answers";
import {
  useAnamnese,
  useReopenAnamnese,
  useSaveAnamnese,
  useShareAnamnese,
  useSignAnamnese,
} from "../anamnese.api";
import { CLIENT_DECLARATION, procedureLabels } from "../anamnese.questions";
import type { SignerOption } from "../anamnese.signers";
import type { AnamneseDto } from "../anamnese.dto";
import { AnamneseView } from "./anamnese-view";
import { goToQuestion, QuestionGroups } from "./question-groups";
import { SignaturePad, type SignaturePadHandle } from "./signature-pad";

/**
 * Preenchimento e assinatura de uma ficha em rascunho.
 *
 * As respostas são um mapa dinâmico por pergunta, então ficam em estado local
 * em vez de `react-hook-form` — casa melhor com um catálogo que pode crescer.
 * A validação de verdade é a do servidor, com o mesmo schema Zod da API.
 */

interface AnamneseFormProps {
  initial: AnamneseDto;
  clientName: string;
  signers: SignerOption[];
}

/**
 * Acompanha a ficha no servidor. Quando a cliente envia pelo link, a `key` muda
 * e a tela remonta com as respostas dela — uma aba aberta há horas não fica
 * mostrando, nem salvando, o que valia antes.
 */
export function AnamneseForm({ initial, clientName, signers }: AnamneseFormProps) {
  const { data: anamnese } = useAnamnese(initial);

  if (anamnese.status === "SIGNED") return <AnamneseView anamnese={anamnese} />;

  return (
    <OpenForm
      key={anamnese.clientSubmittedAt ?? "aberta"}
      anamnese={anamnese}
      clientName={clientName}
      signers={signers}
    />
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

/** Abre o WhatsApp. O navegador do iPhone pode barrar uma janela aberta depois
 *  de esperar o servidor; aí o aviso traz um botão, que é um toque de verdade. */
function openWhatsApp(url: string): void {
  const opened = window.open(url, "_blank");
  if (opened) {
    opened.opener = null;
    return;
  }
  toast("O link está pronto.", {
    duration: 20_000,
    action: { label: "Abrir WhatsApp", onClick: () => window.open(url, "_blank", "noopener") },
  });
}

function OpenForm({
  anamnese,
  clientName,
  signers,
}: {
  anamnese: AnamneseDto;
  clientName: string;
  signers: SignerOption[];
}) {
  const router = useRouter();
  const [answers, setAnswers] = useState<AnswerState>(() =>
    initialAnswerState(anamnese.procedure, anamnese.answers),
  );
  const [observations, setObservations] = useState(anamnese.observations ?? "");
  const [dirty, setDirty] = useState(false);
  const [triedToSign, setTriedToSign] = useState(false);
  const [clientUnsigned, setClientUnsigned] = useState(true);
  const [proUnsigned, setProUnsigned] = useState(true);
  const [signerIndex, setSignerIndex] = useState(0);

  const clientPad = useRef<SignaturePadHandle>(null);
  const proPad = useRef<SignaturePadHandle>(null);

  const saveMutation = useSaveAnamnese(anamnese.id);
  const signMutation = useSignAnamnese(anamnese.id);
  const shareMutation = useShareAnamnese(anamnese.id);
  const reopenMutation = useReopenAnamnese(anamnese.id);

  // A cliente já preencheu e assinou pelo link? Então falta só a contra-assinatura,
  // e o que ela respondeu aparece para conferir, não para editar.
  const submittedAt = anamnese.clientSubmittedAt
    ? formatDateTime(new Date(anamnese.clientSubmittedAt))
    : null;
  const clientSigned = submittedAt !== null;

  const signer = signers[signerIndex] ?? signers[0];
  const answersInput = toAnswersInput(answers);
  const missing = clientSigned ? [] : missingAnswers(anamnese.procedure, answersInput);
  const attention = countAttention(answersInput);
  const readyToSign = missing.length === 0 && !proUnsigned && (clientSigned || !clientUnsigned);

  function handleAnswer(id: string, patch: Partial<AnswerState[string]>) {
    setDirty(true);
    setAnswers((prev) => ({ ...prev, [id]: { ...prev[id]!, ...patch } }));
  }

  async function saveDraft() {
    await saveMutation.mutateAsync({
      answers: answersInput,
      observations: observations.trim() || null,
    });
    setDirty(false);
  }

  async function handleSaveDraft() {
    try {
      await saveDraft();
      toast.success("Rascunho salvo.");
    } catch (error) {
      toast.error(errorMessage(error, "Não foi possível salvar o rascunho. Tente novamente."));
    }
  }

  async function handleShare() {
    try {
      // O que já foi respondido aqui vai junto: a cliente continua de onde parou.
      if (dirty) await saveDraft();
      const { whatsappUrl } = await shareMutation.mutateAsync();
      openWhatsApp(whatsappUrl);
    } catch (error) {
      toast.error(errorMessage(error, "Não foi possível gerar o link. Tente novamente."));
    }
  }

  async function handleReopen() {
    try {
      await reopenMutation.mutateAsync();
      toast.success("Ficha reaberta. A cliente precisa assinar de novo.");
    } catch (error) {
      toast.error(errorMessage(error, "Não foi possível reabrir a ficha. Tente novamente."));
    }
  }

  /** Mostra o que falta e leva até lá, em vez de um botão desabilitado e mudo. */
  function showWhatIsMissing() {
    setTriedToSign(true);
    if (missing[0]) {
      goToQuestion(missing[0]);
      toast.error(
        missing.length === 1
          ? "Falta responder 1 pergunta."
          : `Falta responder ${missing.length} perguntas.`,
      );
    } else if (!clientSigned && clientUnsigned) {
      clientPad.current?.scrollIntoView();
      toast.error("Falta a assinatura da cliente.");
    } else {
      proPad.current?.scrollIntoView();
      toast.error("Falta a assinatura da profissional.");
    }
  }

  async function handleSign() {
    const professionalSignature = proPad.current?.toDataURL();
    const clientSignature = clientSigned ? null : clientPad.current?.toDataURL();
    if (!professionalSignature || (!clientSigned && !clientSignature)) {
      showWhatIsMissing();
      return;
    }

    try {
      const signed = await signMutation.mutateAsync({
        professionalSignature,
        ...(signer?.professionalId && { professionalId: signer.professionalId }),
        // Só no fluxo presencial. Quando a cliente assinou pelo link, vale o que
        // está guardado, e o servidor recusa qualquer resposta enviada daqui.
        ...(clientSignature && {
          clientSignature,
          answers: answersInput,
          observations: observations.trim() || null,
        }),
      });
      toast.success("Anamnese assinada.");
      router.replace(`/clientes/${signed.clientId}/anamnese/${signed.id}`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error, "Não foi possível assinar. Tente novamente."));
    }
  }

  const signLabel = clientSigned ? "Conferir e contra-assinar" : "Assinar e finalizar";

  return (
    <div className="flex flex-col gap-4">
      {/* Cabeçalho: de qual procedimento é esta ficha. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-gold-700">Anamnese</p>
          <h1 className="font-display text-2xl text-ink-900">
            {procedureLabels[anamnese.procedure]}
          </h1>
          <p className="text-sm text-ink-600">{clientName}</p>
        </div>
        {!clientSigned && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleShare}
            loading={shareMutation.isPending}
          >
            <MessageCircle className="size-4" aria-hidden />
            Enviar por WhatsApp
          </Button>
        )}
      </div>

      {/* A cliente preencheu pelo link: falta só a profissional conferir e assinar. */}
      {clientSigned && (
        <div className="flex items-start gap-2.5 rounded-(--radius-card) border border-success/25 bg-success-soft p-4">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
          <div className="text-sm text-ink-700">
            <p className="font-medium text-success">A cliente preencheu e assinou pelo link.</p>
            <p className="mt-0.5">
              Enviou em {submittedAt}. Confira as respostas abaixo e contra-assine para finalizar.
              Se algo estiver errado, reabra a ficha: ela corrige e assina de novo.
            </p>
            <ConfirmDialog
              trigger={
                <Button type="button" variant="secondary" size="sm" className="mt-3">
                  <RotateCcw className="size-4" aria-hidden />
                  Reabrir para correção
                </Button>
              }
              title="Reabrir esta ficha?"
              description="As respostas continuam aqui, mas a assinatura da cliente é descartada. Ela vai precisar assinar de novo, pelo mesmo link ou no studio."
              confirmLabel="Reabrir"
              onConfirm={handleReopen}
            />
          </div>
        </div>
      )}

      {/* ── Questionário ────────────────────────────────────────────────── */}
      <QuestionGroups
        procedure={anamnese.procedure}
        answers={answers}
        onChange={clientSigned ? undefined : handleAnswer}
        highlightMissing={triedToSign}
      />

      {/* ── Observações ─────────────────────────────────────────────────── */}
      <Card>
        <CardHeader
          title="Observações"
          description={
            clientSigned
              ? "O que a cliente assinou junto com as respostas"
              : "Qualquer informação relevante ao atendimento"
          }
        />
        <CardBody>
          {clientSigned ? (
            <p className="whitespace-pre-wrap text-sm text-ink-900">
              {anamnese.observations ?? "Nenhuma observação."}
            </p>
          ) : (
            <Field label="Anotações">
              <Textarea
                value={observations}
                onChange={(e) => {
                  setDirty(true);
                  setObservations(e.target.value);
                }}
                rows={3}
                maxLength={2000}
                placeholder="Sensibilidades, cuidados especiais, combinados…"
              />
            </Field>
          )}
        </CardBody>
      </Card>

      {/* ── Assinaturas ─────────────────────────────────────────────────── */}
      <Card>
        <CardHeader
          title="Declaração e assinaturas"
          description="Ao assinar, a ficha vira um documento e não pode mais ser alterada."
        />
        <CardBody className="flex flex-col gap-5">
          <p className="rounded-(--radius-field) bg-surface-muted p-3 text-xs leading-relaxed text-ink-600">
            {CLIENT_DECLARATION}
          </p>

          {clientSigned ? (
            <div className="rounded-(--radius-field) border border-success/25 bg-success-soft px-3 py-2.5">
              <p className="flex items-center gap-2 text-sm text-success">
                <ShieldCheck className="size-4 shrink-0" aria-hidden />
                {clientName} assinou pelo link em {submittedAt}.
              </p>
              {anamnese.clientSignature && (
                // Data URI PNG gerado pelo próprio app.
                <Image
                  src={anamnese.clientSignature}
                  alt={`Assinatura de ${clientName}`}
                  width={320}
                  height={96}
                  unoptimized
                  className="mt-2 max-h-24 w-auto object-contain"
                />
              )}
            </div>
          ) : (
            <SignaturePad
              ref={clientPad}
              label={`Assinatura da cliente — ${clientName}`}
              onChangeEmpty={setClientUnsigned}
            />
          )}

          <div className="flex flex-col gap-3">
            {signers.length > 1 && (
              <Field label="Quem atendeu e está assinando">
                <Select
                  value={signerIndex}
                  onChange={(event) => setSignerIndex(Number(event.target.value))}
                >
                  {signers.map((option, index) => (
                    <option key={option.professionalId ?? "login"} value={index}>
                      {option.identity.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <SignaturePad
              ref={proPad}
              label="Assinatura da profissional"
              onChangeEmpty={setProUnsigned}
            />
            {signer && (
              <p className="text-xs text-ink-600">
                Vai para o documento: {signer.identity.name} · {signer.identity.title} ·{" "}
                {signer.identity.documentLabel} {signer.identity.document}
              </p>
            )}
          </div>
        </CardBody>
      </Card>

      {/* ── Ações ───────────────────────────────────────────────────────── */}
      <div className="sticky bottom-16 z-10 flex flex-col-reverse gap-2 rounded-(--radius-card) border border-line bg-surface/95 p-3 shadow-(--shadow-card) backdrop-blur-md sm:bottom-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-center text-xs text-ink-600 sm:text-left">
          {missing.length > 0 &&
            `${Object.keys(answers).length - missing.length} de ${Object.keys(answers).length} respondidas · `}
          {attention === 0
            ? "Nada pede atenção."
            : attention === 1
              ? "1 resposta pede atenção."
              : `${attention} respostas pedem atenção.`}
        </p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          {!clientSigned && (
            <Button
              type="button"
              variant="secondary"
              onClick={handleSaveDraft}
              loading={saveMutation.isPending}
            >
              <Save className="size-4" aria-hidden />
              Salvar rascunho
            </Button>
          )}

          {readyToSign ? (
            <ConfirmDialog
              trigger={
                <Button type="button">
                  <Check className="size-4" aria-hidden />
                  {signLabel}
                </Button>
              }
              title="Assinar a anamnese?"
              description="Depois de assinada, a ficha não pode mais ser alterada. Para mudar algo, você criará uma nova anamnese."
              confirmLabel="Assinar"
              onConfirm={handleSign}
            />
          ) : (
            <Button type="button" onClick={showWhatIsMissing}>
              <Check className="size-4" aria-hidden />
              {signLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
