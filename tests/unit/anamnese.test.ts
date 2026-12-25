import { describe, expect, it } from "vitest";
import {
  countAttention,
  initialAnswerState,
  missingAnswers,
  toAnswersInput,
} from "@/modules/anamnese/anamnese.answers";
import { restoreDraft, serializeDraft } from "@/modules/anamnese/anamnese.local-draft";
import { buildSignerOptions } from "@/modules/anamnese/anamnese.signers";
import { fitStrokes, isSignature, type Stroke } from "@/modules/anamnese/signature-geometry";

describe("anamnese: respostas", () => {
  it("pergunta nova começa sem resposta e fica fora do envio", () => {
    const state = initialAnswerState("HENNA", { gestante: { value: false, detail: "" } });
    expect(state.gestante?.value).toBe(false);
    expect(state.lactante?.value).toBeNull();
    expect(toAnswersInput(state)).toEqual({ gestante: { value: false, detail: "" } });
    expect(missingAnswers("HENNA", toAnswersInput(state))).not.toContain("gestante");
    expect(missingAnswers("HENNA", toAnswersInput(state))).toContain("lactante");
  });

  it("voltar para \"não\" descarta o detalhe do \"sim\"", () => {
    const state = initialAnswerState("HENNA", {});
    state.gestante = { value: false, detail: "20 semanas" };
    expect(toAnswersInput(state).gestante).toEqual({ value: false, detail: "" });
  });

  it.each(["ll_patch_test", "bl_patch_test", "hn_patch_test"])(
    "teste de toque (%s): alerta quem não fez ou teve reação",
    (id) => {
      expect(countAttention({ [id]: { value: true, detail: "" } })).toBe(0);
      expect(countAttention({ [id]: { value: false, detail: "" } })).toBe(1);
      expect(countAttention({ [id]: { value: true, detail: "coceira" } })).toBe(1);
    },
  );

  it("nas demais perguntas quem alerta é o \"sim\"", () => {
    expect(countAttention({ gestante: { value: true, detail: "" } })).toBe(1);
    expect(countAttention({ gestante: { value: false, detail: "" } })).toBe(0);
  });
});

describe("anamnese: assinatura desenhada", () => {
  const signature: Stroke[] = [
    [
      { x: 500, y: 20 },
      { x: 700, y: 120 },
    ],
  ];

  it("um toque ou um risquinho não vale como assinatura", () => {
    expect(isSignature([])).toBe(false);
    expect(isSignature([[{ x: 10, y: 10 }]])).toBe(false);
    expect(
      isSignature([
        [
          { x: 10, y: 10 },
          { x: 20, y: 10 },
        ],
      ]),
    ).toBe(false);
    expect(isSignature(signature)).toBe(true);
  });

  it("girar o celular encolhe a assinatura em vez de cortar", () => {
    const fitted = fitStrokes(signature, 328, 160).flat();
    for (const point of fitted) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(328);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(160);
    }
    // Mesma proporção: 200 × 100 continua 2 para 1.
    const [a, b] = fitted;
    expect((b!.x - a!.x) / (b!.y - a!.y)).toBeCloseTo(2);
  });

  it("não mexe no que já cabe", () => {
    expect(fitStrokes(signature, 740, 160)).toBe(signature);
  });
});

describe("anamnese: rascunho no aparelho da cliente", () => {
  const base = initialAnswerState("HENNA", {});
  const now = Date.UTC(2026, 11, 24);
  const day = 24 * 60 * 60 * 1000;
  const draft = {
    answers: { ...base, gestante: { value: true, detail: "20 semanas" } },
    observations: "alergia a esmalte",
  };

  it("recupera respostas e observações", () => {
    const restored = restoreDraft(serializeDraft(draft, now), base, now + day);
    expect(restored?.answers.gestante).toEqual({ value: true, detail: "20 semanas" });
    expect(restored?.answers.lactante?.value).toBeNull();
    expect(restored?.observations).toBe("alergia a esmalte");
  });

  it("ignora o que venceu, veio quebrado ou não é mais pergunta", () => {
    expect(restoreDraft(serializeDraft(draft, now), base, now + 8 * day)).toBeNull();
    expect(restoreDraft("{quebrado", base, now)).toBeNull();
    expect(restoreDraft("null", base, now)).toBeNull();
    expect(restoreDraft(null, base, now)).toBeNull();
    const retired = JSON.stringify({ savedAt: now, answers: { aposentada: { value: true } } });
    expect(restoreDraft(retired, base, now)?.answers).toEqual(base);
  });
});

describe("anamnese: quem assina como profissional", () => {
  const marina = { id: "p1", name: "Marina", isOwner: true, isCurrentUser: false };
  const bia = { id: "p2", name: "Bia", isOwner: false, isCurrentUser: false };

  it("a proprietária assina como responsável técnica", () => {
    const [first, second] = buildSignerOptions({ name: "Marina", role: "OWNER" }, [
      bia,
      { ...marina, isCurrentUser: true },
    ]);
    expect(first?.professionalId).toBe("p1");
    expect(first?.identity.title).toBe("Lash Designer responsável");
    expect(second?.identity).toMatchObject({ name: "Bia", title: "Profissional" });
  });

  it("outra profissional assina com o próprio nome, e aparece primeiro", () => {
    const [first] = buildSignerOptions({ name: "Bia", role: "PRO" }, [
      marina,
      { ...bia, isCurrentUser: true },
    ]);
    expect(first).toMatchObject({ professionalId: "p2", identity: { name: "Bia" } });
  });

  it("sem vínculo com o login, o nome igual evita a pessoa em dobro", () => {
    const options = buildSignerOptions({ name: "BIA ", role: "PRO" }, [marina, bia]);
    expect(options.map((option) => option.professionalId)).toEqual(["p2", "p1"]);

    const owner = buildSignerOptions({ name: "Marina", role: "OWNER" }, [
      bia,
      { ...marina, isOwner: false },
    ]);
    expect(owner.map((option) => option.professionalId)).toEqual(["p1", "p2"]);
    expect(owner[0]?.identity.title).toBe("Lash Designer responsável");
  });

  it("quem tem login mas não está na agenda também pode assinar", () => {
    const [first] = buildSignerOptions({ name: "Carla", role: "PRO" }, [marina, bia]);
    expect(first).toMatchObject({ professionalId: null, identity: { name: "Carla" } });
  });
});
