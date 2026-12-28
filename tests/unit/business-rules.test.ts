import { existsSync, rmSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { SessionUser } from "@/core/auth/session";

/**
 * As duas regras que sustentam o sistema, exercitadas contra um SQLite de
 * verdade — e não contra dublês.
 *
 * Ambas dependem de estado no banco (o que já existe na agenda, o saldo
 * acumulado do razão), e um dublê só provaria que o dublê funciona. O banco de
 * teste é um arquivo próprio, recriado do zero a cada execução.
 */

const TEST_DB = "./.test.db";

process.env.DATABASE_URL = `file:${TEST_DB}`;
process.env.AUTH_SECRET = "segredo-de-teste-com-tamanho-mais-que-suficiente-aqui";

const owner: SessionUser = {
  id: "user-teste",
  name: "Dell",
  email: "teste@dellbeautystudio.com.br",
  role: "OWNER",
};

/** Importados depois que a env está posta — o módulo de banco lê no import. */
type Modules = {
  db: typeof import("@/core/db").db;
  schema: typeof import("@/core/db/schema");
  agenda: typeof import("@/modules/agenda/agenda.service");
  agendaDto: typeof import("@/modules/agenda/agenda.dto");
  inventory: typeof import("@/modules/inventory/inventory.service");
  inventoryDto: typeof import("@/modules/inventory/inventory.dto");
  clients: typeof import("@/modules/clients/client.service");
  clientDto: typeof import("@/modules/clients/client.dto");
  errors: typeof import("@/core/api/errors");
  auth: typeof import("@/modules/auth/auth.service");
  anamnese: typeof import("@/modules/anamnese/anamnese.service");
  marketing: typeof import("@/modules/marketing/marketing.service");
  agendaRepository: typeof import("@/modules/agenda/agenda.repository");
  eq: typeof import("drizzle-orm").eq;
};

let m: Modules;
let clientId: string;
let serviceId: string;
let professionalId: string;

beforeAll(async () => {
  for (const suffix of ["", "-shm", "-wal"]) {
    const path = `${TEST_DB}${suffix}`;
    if (existsSync(path)) rmSync(path);
  }
  m = {
    db: (await import("@/core/db")).db,
    schema: await import("@/core/db/schema"),
    agenda: await import("@/modules/agenda/agenda.service"),
    agendaDto: await import("@/modules/agenda/agenda.dto"),
    inventory: await import("@/modules/inventory/inventory.service"),
    inventoryDto: await import("@/modules/inventory/inventory.dto"),
    clients: await import("@/modules/clients/client.service"),
    clientDto: await import("@/modules/clients/client.dto"),
    errors: await import("@/core/api/errors"),
    auth: await import("@/modules/auth/auth.service"),
    anamnese: await import("@/modules/anamnese/anamnese.service"),
    marketing: await import("@/modules/marketing/marketing.service"),
    agendaRepository: await import("@/modules/agenda/agenda.repository"),
    eq: (await import("drizzle-orm")).eq,
  };

  const { migrate } = await import("drizzle-orm/libsql/migrator");
  await migrate(m.db, { migrationsFolder: "./drizzle" });

  await m.db.insert(m.schema.users).values({
    id: owner.id,
    name: owner.name,
    email: owner.email,
    passwordHash: "x",
    role: "OWNER",
  });

  const client = await m.clients.createClient(
    m.clientDto.createClientSchema.parse({
      name: "Camila Ferraz",
      phone: "41988776655",
      lgpdConsent: true,
    }),
    owner,
  );
  clientId = client.id;

  const service = await m.agenda.createService(
    m.agendaDto.createServiceSchema.parse({
      name: "Volume Brasileiro",
      durationMin: 120,
      priceCents: 18000,
    }),
  );
  serviceId = service.id;

  const serviceSobrancelha = await m.agenda.createService(
    m.agendaDto.createServiceSchema.parse({
      name: "Design de Sobrancelha",
      durationMin: 30,
      priceCents: 5000,
    }),
  );
  serviceSobrancelhaId = serviceSobrancelha.id;

  const professional = await m.agenda.createProfessional(
    m.agendaDto.createProfessionalSchema.parse({ name: "Dell" }),
  );
  professionalId = professional.id;
}, 60_000);

let serviceSobrancelhaId: string;

const at = (time: string) => `2026-09-15T${time}:00.000Z`;

async function marcar(startAt: string, options?: { status?: string }) {
  return m.agenda.createAppointment(
    m.agendaDto.createAppointmentSchema.parse({
      clientId,
      serviceId,
      professionalId,
      startAt,
      ...(options?.status && { status: options.status }),
    }),
    owner,
  );
}

describe("agenda: uma profissional não fica em dois lugares ao mesmo tempo", () => {
  it("calcula o fim a partir da duração do procedimento", async () => {
    const appointment = await marcar(at("12:00"));
    // 12:00 + 120min
    expect(appointment.endAt).toBe(at("14:00"));
    expect(appointment.priceCents).toBe(18000); // preço copiado do procedimento
  });

  it("acumula a duração e o preço de múltiplos procedimentos no mesmo agendamento", async () => {
    // Cílios (120min) + Sobrancelha (30min) = 150min (2h30m)
    // 05:00 + 150min = 07:30
    const appointment = await m.agenda.createAppointment(
      m.agendaDto.createAppointmentSchema.parse({
        clientId,
        serviceIds: [serviceId, serviceSobrancelhaId],
        professionalId,
        startAt: at("05:00"),
      }),
      owner,
    );

    expect(appointment.endAt).toBe(at("07:30"));
    expect(appointment.priceCents).toBe(23000); // 18000 + 5000
    expect(appointment.services).toHaveLength(2);
    expect(appointment.services.map((s) => s.name)).toEqual([
      "Volume Brasileiro",
      "Design de Sobrancelha",
    ]);

    // Horário intermediário (06:00) cai dentro do atendimento e deve ser recusado
    await expect(marcar(at("06:00"))).rejects.toThrow();

    // Horário que encosta no término (07:30) é aceito
    const nextApp = await m.agenda.createAppointment(
      m.agendaDto.createAppointmentSchema.parse({
        clientId,
        serviceId: serviceSobrancelhaId,
        professionalId,
        startAt: at("07:30"),
      }),
      owner,
    );
    expect(nextApp.startAt).toBe(at("07:30"));
  });

  it("salva múltiplos procedimentos ao editar e recalcula duração e preço", async () => {
    const original = await marcar(at("02:00"));

    const updated = await m.agenda.updateAppointment(
      original.id,
      m.agendaDto.updateAppointmentSchema.parse({
        serviceIds: [serviceId, serviceSobrancelhaId],
      }),
    );

    expect(updated.services.map((service) => service.id)).toEqual([
      serviceId,
      serviceSobrancelhaId,
    ]);
    expect(updated.endAt).toBe(at("04:30"));
    expect(updated.priceCents).toBe(23000);
  });

  it("não altera parcialmente o atendimento se falhar ao substituir os procedimentos", async () => {
    const original = await marcar(at("08:00"));

    await expect(
      m.agendaRepository.updateAppointmentRow(original.id, { notes: "não pode persistir" }, [
        { serviceId: "servico-inexistente", durationMin: 30, priceCents: 5000 },
      ]),
    ).rejects.toThrow();

    const unchanged = await m.agenda.getAppointment(original.id);
    expect(unchanged.notes).toBeNull();
    expect(unchanged.services.map((service) => service.id)).toEqual([serviceId]);
  });

  it("recusa horário que cai dentro de outro atendimento", async () => {
    await expect(marcar(at("13:00"))).rejects.toThrow();

    try {
      await marcar(at("13:00"));
    } catch (error) {
      expect(m.errors.isAppError(error)).toBe(true);
      if (m.errors.isAppError(error)) {
        expect(error.status).toBe(409);
        // A mensagem diz com quem colide — é o que a recepção precisa saber.
        expect(error.message).toContain("Camila Ferraz");
        expect(error.fields?.startAt).toBeDefined();
      }
    }
  });

  it("aceita horário que encosta no anterior sem invadir", async () => {
    // O de 12:00 termina às 14:00; começar exatamente às 14:00 é válido.
    const appointment = await marcar(at("14:00"));
    expect(appointment.startAt).toBe(at("14:00"));
  });

  it("libera o horário quando o atendimento é cancelado", async () => {
    const original = await marcar(at("18:00"));
    await expect(marcar(at("18:30"))).rejects.toThrow();

    await m.agenda.updateAppointment(original.id, { status: "CANCELED" });

    // Cancelado não ocupa mais a grade.
    const reused = await marcar(at("18:30"));
    expect(reused.id).not.toBe(original.id);

    // Reativar também precisa respeitar quem ocupou a vaga enquanto ele estava cancelado.
    await expect(
      m.agenda.updateAppointment(original.id, { status: "SCHEDULED" }),
    ).rejects.toThrow();
  });

  it("limpa o motivo de cancelamento ao reativar", async () => {
    const appointment = await marcar(at("00:00"));
    await m.agenda.updateAppointment(appointment.id, {
      status: "CANCELED",
      cancelReason: "Cliente desmarcou",
    });

    const reactivated = await m.agenda.updateAppointment(appointment.id, { status: "CONFIRMED" });
    expect(reactivated.cancelReason).toBeNull();
  });

  it("ao remarcar, não colide consigo mesmo", async () => {
    const appointment = await marcar(at("21:00"));
    const moved = await m.agenda.updateAppointment(appointment.id, {
      startAt: new Date(at("21:30")),
    });
    expect(moved.startAt).toBe(at("21:30"));
    // A duração original foi preservada ao arrastar.
    expect(moved.endAt).toBe(at("23:30"));
  });
});

describe("agenda: editar um atendimento não reescreve o que foi combinado", () => {
  const on = (day: string, time: string) => `2026-10-${day}T${time}:00.000Z`;

  /** Marca com a tabela da época e só então muda duração e preço do procedimento. */
  async function marcarEReajustar(startAt: string) {
    const service = await m.agenda.createService(
      m.agendaDto.createServiceSchema.parse({
        name: "Lash Lifting",
        durationMin: 60,
        priceCents: 15000,
      }),
    );
    const appointment = await m.agenda.createAppointment(
      m.agendaDto.createAppointmentSchema.parse({
        clientId,
        serviceIds: [service.id],
        professionalId,
        startAt,
        priceCents: 14000, // desconto combinado
      }),
      owner,
    );
    await m.agenda.updateService(service.id, { durationMin: 90, priceCents: 20000 });
    return { service, appointment };
  }

  /** O que o diálogo envia ao salvar: todos os campos, mesmo os que não mudaram. */
  function comoATelaEnvia(
    appointment: Awaited<ReturnType<typeof m.agenda.getAppointment>>,
    changes: Record<string, unknown>,
  ) {
    return m.agendaDto.updateAppointmentSchema.parse({
      clientId: appointment.client.id,
      serviceIds: appointment.services.map((service) => service.id),
      professionalId: appointment.professional.id,
      startAt: appointment.startAt,
      status: appointment.status,
      priceCents: appointment.priceCents,
      notes: appointment.notes,
      ...changes,
    });
  }

  it("concluir mantém horário, preço e procedimentos da época", async () => {
    const { appointment } = await marcarEReajustar(on("01", "12:00"));

    const done = await m.agenda.updateAppointment(
      appointment.id,
      comoATelaEnvia(appointment, { status: "DONE" }),
    );

    expect(done.status).toBe("DONE");
    expect(done.endAt).toBe(on("01", "13:00"));
    expect(done.priceCents).toBe(14000);
    expect(done.services).toMatchObject([{ durationMin: 60, priceCents: 15000 }]);
  });

  it("concluir não esbarra no atendimento seguinte porque o procedimento ficou mais longo", async () => {
    const { appointment } = await marcarEReajustar(on("02", "12:00"));
    await marcar(on("02", "13:00"));

    await expect(
      m.agenda.updateAppointment(appointment.id, comoATelaEnvia(appointment, { status: "DONE" })),
    ).resolves.toMatchObject({ status: "DONE", endAt: on("02", "13:00") });
  });

  it("remarcar leva junto a duração combinada, e ainda respeita quem já está no horário", async () => {
    const { appointment } = await marcarEReajustar(on("03", "12:00"));
    await marcar(on("03", "16:00"));

    const moved = await m.agenda.updateAppointment(
      appointment.id,
      comoATelaEnvia(appointment, { startAt: on("03", "15:00") }),
    );
    expect(moved.endAt).toBe(on("03", "16:00"));

    await expect(
      m.agenda.updateAppointment(
        appointment.id,
        comoATelaEnvia(moved, { startAt: on("03", "15:30") }),
      ),
    ).rejects.toThrow();
  });

  it("acrescentar um procedimento usa a tabela atual só para o novo", async () => {
    const { service, appointment } = await marcarEReajustar(on("04", "12:00"));

    const updated = await m.agenda.updateAppointment(
      appointment.id,
      m.agendaDto.updateAppointmentSchema.parse({ serviceIds: [service.id, serviceSobrancelhaId] }),
    );

    expect(updated.services).toMatchObject([
      { durationMin: 60, priceCents: 15000 },
      { durationMin: 30, priceCents: 5000 },
    ]);
    expect(updated.endAt).toBe(on("04", "13:30"));
    expect(updated.priceCents).toBe(20000);
  });
});

describe("estoque: o razão é a verdade", () => {
  let productId: string;

  it("a quantidade inicial entra como movimento", async () => {
    const product = await m.inventory.createProduct(
      m.inventoryDto.createProductSchema.parse({
        name: "Cola para extensão",
        unit: "UN",
        initialQty: 3,
        minQty: 2,
        costCents: 8900,
      }),
      owner,
    );
    productId = product.id;

    expect(product.currentQty).toBe(3);

    const movements = await m.inventory.listMovements(productId);
    expect(movements).toHaveLength(1);
    expect(movements[0]?.type).toBe("IN");
    expect(movements[0]?.balanceAfter).toBe(3);
  });

  it("só a proprietária pode informar custos pela API", async () => {
    const reception: SessionUser = { ...owner, id: "user-reception-inventory", role: "RECEPTION" };

    await expect(
      m.inventory.createProduct(
        m.inventoryDto.createProductSchema.parse({ name: "Produto restrito", costCents: 100 }),
        reception,
      ),
    ).rejects.toThrow();

    await expect(
      m.inventory.updateProduct(productId, { costCents: 100 }, reception),
    ).rejects.toThrow();

    await expect(
      m.inventory.registerMovement(
        m.inventoryDto.createMovementSchema.parse({
          productId,
          type: "IN",
          quantity: 1,
          unitCostCents: 100,
        }),
        reception,
      ),
    ).rejects.toThrow();
  });

  it("saída reduz o saldo e dispara o alerta de mínimo", async () => {
    const product = await m.inventory.registerMovement(
      m.inventoryDto.createMovementSchema.parse({ productId, type: "OUT", quantity: 1 }),
      owner,
    );
    expect(product.currentQty).toBe(2);
    expect(product.isLow).toBe(true); // saldo igual ao mínimo já pede reposição
  });

  it("recusa saída que deixaria o saldo negativo", async () => {
    try {
      await m.inventory.registerMovement(
        m.inventoryDto.createMovementSchema.parse({ productId, type: "OUT", quantity: 99 }),
        owner,
      );
      throw new Error("deveria ter recusado");
    } catch (error) {
      expect(m.errors.isAppError(error)).toBe(true);
      if (m.errors.isAppError(error)) {
        expect(error.status).toBe(409);
        // A mensagem indica a saída: usar o ajuste de inventário.
        expect(error.message).toContain("Ajuste de inventário");
      }
    }
  });

  it("ajuste define o saldo contado, não a variação", async () => {
    // Saldo era 2; a contagem achou 5 → o razão registra +3.
    const product = await m.inventory.registerMovement(
      m.inventoryDto.createMovementSchema.parse({
        productId,
        type: "ADJUST",
        quantity: 5,
        reason: "Contagem do mês",
      }),
      owner,
    );
    expect(product.currentQty).toBe(5);

    const [latest] = await m.inventory.listMovements(productId);
    expect(latest?.type).toBe("ADJUST");
    expect(latest?.qtyDelta).toBe(3);
    expect(latest?.balanceAfter).toBe(5);
  });

  it("o saldo em cache bate com a soma do razão", async () => {
    const result = await m.inventory.reconcileProduct(productId, owner);
    expect(result.corrected).toBe(false);
    expect(result.before).toBe(result.after);
  });

  it("recusa movimento que não altera nada", async () => {
    await expect(
      m.inventory.registerMovement(
        m.inventoryDto.createMovementSchema.parse({ productId, type: "ADJUST", quantity: 5 }),
        owner,
      ),
    ).rejects.toThrow();
  });

  it("perda também baixa o saldo", async () => {
    const product = await m.inventory.registerMovement(
      m.inventoryDto.createMovementSchema.parse({
        productId,
        type: "LOSS",
        quantity: 1,
        reason: "Frasco quebrou",
      }),
      owner,
    );
    expect(product.currentQty).toBe(4);
  });
});

describe("clientes: uma pessoa, uma ficha", () => {
  it("recusa telefone já cadastrado, dizendo de quem é", async () => {
    try {
      await m.clients.createClient(
        m.clientDto.createClientSchema.parse({ name: "Outra Pessoa", phone: "(41) 98877-6655" }),
        owner,
      );
      throw new Error("deveria ter recusado");
    } catch (error) {
      expect(m.errors.isAppError(error)).toBe(true);
      if (m.errors.isAppError(error)) {
        expect(error.status).toBe(409);
        expect(error.message).toContain("Camila Ferraz");
        expect(error.fields?.phone).toBeDefined();
      }
    }
  });

  it("esconde observações de saúde da recepção", async () => {
    await m.clients.updateClient(clientId, { healthNotes: "Alergia a cianoacrilato" }, owner);

    const forOwner = await m.clients.getClient(clientId, owner);
    expect(forOwner.healthNotes).toBe("Alergia a cianoacrilato");

    const reception: SessionUser = { ...owner, role: "RECEPTION" };
    const forReception = await m.clients.getClient(clientId, reception);
    expect(forReception.healthNotes).toBeUndefined();
  });

  it("registra a data do consentimento LGPD", async () => {
    const client = await m.clients.getClient(clientId, owner);
    expect(client.hasLgpdConsent).toBe(true);
    expect(client.lgpdConsentAt).not.toBeNull();
  });

  it("só a proprietária apaga dados em definitivo", async () => {
    const reception: SessionUser = { ...owner, role: "RECEPTION" };
    await expect(m.clients.eraseClient(clientId, reception)).rejects.toThrow();
  });
});

describe("sessão: o cookie prova identidade, o banco decide permissão", () => {
  /**
   * O token de sessão vale 30 dias e carrega o papel congelado no momento do
   * login. Se a autorização confiasse só nele, desativar alguém ou rebaixar seu
   * papel não teria efeito nenhum até o token vencer. Estes três testes cobrem
   * exatamente isso.
   */

  it("resolve o usuário quando ele existe e está ativo", async () => {
    const resolved = await m.auth.resolveSessionUser(owner.id);
    expect(resolved).not.toBeNull();
    expect(resolved?.email).toBe(owner.email);
    expect(resolved?.role).toBe("OWNER");
  });

  it("recusa a sessão de quem foi desativado", async () => {
    const [desativada] = await m.db
      .insert(m.schema.users)
      .values({
        name: "Ex-funcionária",
        email: "saiu@dellbeautystudio.com.br",
        passwordHash: "x",
        role: "RECEPTION",
        active: false,
      })
      .returning();

    expect(await m.auth.resolveSessionUser(desativada!.id)).toBeNull();
  });

  it("devolve o papel atual do banco, não o que estava no token", async () => {
    const [promovida] = await m.db
      .insert(m.schema.users)
      .values({
        name: "Promovida",
        email: "promovida@dellbeautystudio.com.br",
        passwordHash: "x",
        role: "RECEPTION",
      })
      .returning();

    // O token dela diria RECEPTION para sempre; o banco passa a dizer OWNER.
    await m.db
      .update(m.schema.users)
      .set({ role: "OWNER" })
      .where(m.eq(m.schema.users.id, promovida!.id));

    expect((await m.auth.resolveSessionUser(promovida!.id))?.role).toBe("OWNER");
  });

  it("recusa a sessão de quem não existe neste banco", async () => {
    // O caso do token assinado com o segredo de outro ambiente.
    expect(await m.auth.resolveSessionUser(crypto.randomUUID())).toBeNull();
  });
});

/** Responde "não" a todas as perguntas do procedimento, com as exceções dadas. */
async function fullAnswers(
  procedure: "CILIOS" | "LASH_LIFTING" | "BROW_LAMINATION" | "HENNA",
  overrides: Record<string, { value: boolean; detail: string }> = {},
) {
  const { missingAnswers } = await import("@/modules/anamnese/anamnese.answers");
  const answers = Object.fromEntries(
    missingAnswers(procedure, {}).map((id) => [id, { value: false, detail: "" }]),
  );
  return { ...answers, ...overrides };
}

describe("anamnese: rascunho vira documento e congela", () => {
  /**
   * As três regras que sustentam a ficha: só quem é do clínico acessa, ficha
   * assinada não muda mais, e assinar congela a identidade de quem assinou.
   */
  const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const pro: SessionUser = { ...owner, id: "user-pro-anamnese", role: "PRO" };
  const reception: SessionUser = { ...owner, id: "user-recep-anamnese", role: "RECEPTION" };

  // A profissional precisa existir de verdade: `createdBy` da ficha aponta para
  // ela e há chave estrangeira para `users`.
  beforeAll(async () => {
    await m.db.insert(m.schema.users).values({
      id: pro.id,
      name: pro.name,
      email: "pro-anamnese@dellbeautystudio.com.br",
      passwordHash: "x",
      role: "PRO",
    });
  });

  it("recepção não acessa nem cria fichas", async () => {
    await expect(m.anamnese.listByClient(clientId, reception)).rejects.toThrow();
    await expect(m.anamnese.createForClient(clientId, "CILIOS", reception)).rejects.toThrow();
  });

  it("não abre dois rascunhos soltos para a mesma cliente", async () => {
    const first = await m.anamnese.createForClient(clientId, "CILIOS", owner);
    const second = await m.anamnese.createForClient(clientId, "CILIOS", owner);
    expect(second.id).toBe(first.id);
    expect(first.status).toBe("DRAFT");
  });

  it("assinar exige as duas assinaturas e congela a identidade", async () => {
    const draft = await m.anamnese.createForClient(clientId, "LASH_LIFTING", pro);

    const signed = await m.anamnese.sign(
      draft.id,
      {
        answers: await fullAnswers("LASH_LIFTING", {
          gestante: { value: true, detail: "20 semanas" },
        }),
        clientSignature: PNG,
        professionalSignature: PNG,
      },
      pro,
    );

    expect(signed.status).toBe("SIGNED");
    expect(signed.signedAt).not.toBeNull();
    // O documento leva o nome de quem assinou, não o da proprietária.
    expect(signed.snapshot?.professional.name).toBe(pro.name);
    expect(signed.snapshot?.client.name).toBeTruthy();
  });

  it("ficha assinada é imutável — nem editar, nem reassinar, nem descartar", async () => {
    const draft = await m.anamnese.createForClient(clientId, "CILIOS", owner);
    const signed = await m.anamnese.sign(
      draft.id,
      {
        answers: await fullAnswers("CILIOS"),
        clientSignature: PNG,
        professionalSignature: PNG,
      },
      owner,
    );

    await expect(
      m.anamnese.saveDraft(signed.id, { observations: "mudança" }, owner),
    ).rejects.toThrow();
    await expect(
      m.anamnese.sign(signed.id, { clientSignature: PNG, professionalSignature: PNG }, owner),
    ).rejects.toThrow();
    await expect(m.anamnese.discardDraft(signed.id, owner)).rejects.toThrow();
  });

  it("não assina com pergunta em branco — silêncio não vira \"não\"", async () => {
    const draft = await m.anamnese.createForClient(clientId, "BROW_LAMINATION", owner);
    const signatures = { clientSignature: PNG, professionalSignature: PNG };

    await expect(m.anamnese.sign(draft.id, signatures, owner)).rejects.toThrow(/Falta responder/);

    const answers: Record<string, { value: boolean; detail: string }> =
      await fullAnswers("BROW_LAMINATION");
    delete answers.gestante;
    await expect(m.anamnese.sign(draft.id, { ...signatures, answers }, owner)).rejects.toThrow(
      "Falta responder 1 pergunta",
    );
    expect((await m.anamnese.getById(draft.id, owner)).status).toBe("DRAFT");
  });

  it("assina em nome de quem atendeu, e só de quem existe", async () => {
    const other = await m.agenda.createProfessional({
      name: "Bianca Souza",
      color: "#c9a227",
      phone: null,
      active: true,
      sortOrder: 9,
    });
    const draft = await m.anamnese.createForClient(clientId, "BROW_LAMINATION", owner);
    const input = {
      answers: await fullAnswers("BROW_LAMINATION"),
      clientSignature: PNG,
      professionalSignature: PNG,
    };

    await expect(
      m.anamnese.sign(draft.id, { ...input, professionalId: "nao-existe" }, owner),
    ).rejects.toThrow();

    const signed = await m.anamnese.sign(
      draft.id,
      { ...input, professionalId: other.id },
      owner,
    );
    expect(signed.snapshot?.professional.name).toBe("Bianca Souza");
    await m.agenda.updateProfessional(other.id, { active: false });
  });
});

describe("anamnese: link público (preenchimento remoto)", () => {
  /**
   * A cliente preenche por um link com token, sem login; a profissional
   * contra-assina depois. O token dá acesso a UMA ficha e só a ela, expira, e
   * depois da assinatura só informa que está tudo certo.
   */
  const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const pro: SessionUser = { ...owner, id: "user-pro-anamnese", role: "PRO" };

  it("gera link, a cliente envia, e a profissional contra-assina", async () => {
    const draft = await m.anamnese.createForClient(clientId, "HENNA", owner);
    const { token, client } = await m.anamnese.createPublicLink(draft.id, owner);
    expect(token.length).toBeGreaterThan(30);
    expect(client.name).toBeTruthy();

    // A cliente abre o link: vê a ficha dela, preenchível.
    const publicView = await m.anamnese.getPublicByToken(token);
    expect(publicView.state).toBe("FILLABLE");
    expect(publicView.procedure).toBe("HENNA");
    expect(publicView.clientFirstName).toBe("Camila");

    // Envia respostas + assinatura dela.
    await m.anamnese.submitPublicByToken(token, {
      answers: await fullAnswers("HENNA"),
      observations: "enviado de casa",
      clientSignature: PNG,
    });

    // Agora está aguardando a profissional; reenvio é recusado.
    expect((await m.anamnese.getPublicByToken(token)).state).toBe("SUBMITTED");
    await expect(
      m.anamnese.submitPublicByToken(token, {
        answers: await fullAnswers("HENNA"),
        clientSignature: PNG,
      }),
    ).rejects.toThrow("já foi enviada");

    // A profissional contra-assina com SÓ a assinatura dela (usa a da cliente já guardada).
    const signed = await m.anamnese.sign(draft.id, { professionalSignature: PNG }, pro);
    expect(signed.status).toBe("SIGNED");

    // Depois de assinada o link diz que está tudo certo, sem mostrar resposta.
    const afterSigning = await m.anamnese.getPublicByToken(token);
    expect(afterSigning.state).toBe("SIGNED");
    expect(afterSigning.answers).toEqual({});
    expect(afterSigning.observations).toBeNull();
  });

  it("nada do que a cliente assinou é alterado por uma tela antiga", async () => {
    const draft = await m.anamnese.createForClient(clientId, "HENNA", owner);
    const { token } = await m.anamnese.createPublicLink(draft.id, owner);
    const sent = await fullAnswers("HENNA", { gestante: { value: true, detail: "12 semanas" } });
    await m.anamnese.submitPublicByToken(token, { answers: sent, clientSignature: PNG });

    // A aba do studio, aberta antes do envio, tenta salvar e assinar o que tem.
    const stale = await fullAnswers("HENNA");
    await expect(m.anamnese.saveDraft(draft.id, { answers: stale }, owner)).rejects.toThrow(
      "já respondeu e assinou",
    );
    await expect(
      m.anamnese.sign(draft.id, { answers: stale, professionalSignature: PNG }, owner),
    ).rejects.toThrow("já respondeu e assinou");
    await expect(
      m.anamnese.sign(draft.id, { clientSignature: PNG, professionalSignature: PNG }, owner),
    ).rejects.toThrow("já respondeu e assinou");

    const kept = await m.anamnese.getById(draft.id, owner);
    expect(kept.status).toBe("DRAFT");
    expect(kept.answers.gestante).toEqual({ value: true, detail: "12 semanas" });
  });

  it("a gravação confere o envio da cliente na própria escrita", async () => {
    // A corrida de verdade: a leitura viu a ficha aberta e a cliente enviou logo
    // depois. A cláusula do UPDATE é a última barreira.
    const repository = await import("@/modules/anamnese/anamnese.repository");
    const draft = await m.anamnese.createForClient(clientId, "HENNA", owner);
    const lost = await repository.updateDraft(draft.id, { answers: {} }, { submittedAt: null });
    expect(lost).toBeUndefined();

    const row = await repository.findById(draft.id);
    const saved = await repository.updateDraft(
      draft.id,
      { observations: null },
      { submittedAt: row!.clientSubmittedAt },
    );
    expect(saved?.id).toBe(draft.id);
  });

  it("reabrir para correção mantém as respostas e derruba a assinatura", async () => {
    const draft = await m.anamnese.createForClient(clientId, "HENNA", owner);
    const { token } = await m.anamnese.createPublicLink(draft.id, owner);

    const reopened = await m.anamnese.reopenForCorrection(draft.id, owner);
    expect(reopened.clientSubmittedAt).toBeNull();
    expect(reopened.answers.gestante?.value).toBe(true);

    // Sem a assinatura dela, a profissional não fecha a ficha sozinha.
    await expect(
      m.anamnese.sign(draft.id, { professionalSignature: PNG }, owner),
    ).rejects.toThrow("Falta a assinatura da cliente");

    // O mesmo link volta a aceitar o preenchimento.
    expect((await m.anamnese.getPublicByToken(token)).state).toBe("FILLABLE");
    await m.anamnese.submitPublicByToken(token, {
      answers: await fullAnswers("HENNA"),
      clientSignature: PNG,
    });
    const signed = await m.anamnese.sign(draft.id, { professionalSignature: PNG }, owner);
    expect(signed.answers.gestante?.value).toBe(false);
    await expect(m.anamnese.reopenForCorrection(draft.id, owner)).rejects.toThrow();
  });

  it("reenviar pelo WhatsApp mantém vivo o link que a cliente já recebeu", async () => {
    const draft = await m.anamnese.createForClient(clientId, "HENNA", owner);
    const first = await m.anamnese.createPublicLink(draft.id, owner);
    const second = await m.anamnese.createPublicLink(draft.id, owner);
    expect(second.token).toBe(first.token);
    expect((await m.anamnese.getPublicByToken(first.token)).state).toBe("FILLABLE");

    // O link é de uma ficha só: outra ficha, outro endereço.
    const other = await m.anamnese.createForClient(clientId, "CILIOS", owner);
    const { token } = await m.anamnese.createPublicLink(other.id, owner);
    expect(token).not.toBe(first.token);
  });

  it("recusa envio da cliente com pergunta em branco", async () => {
    const draft = await m.anamnese.createForClient(clientId, "HENNA", owner);
    const { token } = await m.anamnese.createPublicLink(draft.id, owner);
    await expect(
      m.anamnese.submitPublicByToken(token, { answers: {}, clientSignature: PNG }),
    ).rejects.toThrow(/Falta responder \d+ perguntas/);
    expect((await m.anamnese.getPublicByToken(token)).state).toBe("FILLABLE");
  });

  it("recusa token desconhecido", async () => {
    await expect(m.anamnese.getPublicByToken("token-que-nao-existe")).rejects.toThrow();
  });

  it("recusa link expirado", async () => {
    const draft = await m.anamnese.createForClient(clientId, "LASH_LIFTING", owner);
    const { token } = await m.anamnese.createPublicLink(draft.id, owner);

    // Força a expiração no passado.
    const hash = (await import("@/modules/anamnese/anamnese.token")).hashAnamneseToken(token);
    await m.db
      .update(m.schema.anamneseForms)
      .set({ publicTokenExpiresAt: new Date(Date.now() - 1000) })
      .where(m.eq(m.schema.anamneseForms.publicTokenHash, hash));

    expect((await m.anamnese.getPublicByToken(token)).state).toBe("EXPIRED");
    await expect(
      m.anamnese.submitPublicByToken(token, {
        answers: await fullAnswers("LASH_LIFTING"),
        clientSignature: PNG,
      }),
    ).rejects.toThrow("expirou");
  });

  it("recepção não gera link (dado clínico)", async () => {
    const draft = await m.anamnese.createForClient(clientId, "BROW_LAMINATION", owner);
    const reception: SessionUser = { ...owner, id: "user-recep-anamnese", role: "RECEPTION" };
    await expect(m.anamnese.createPublicLink(draft.id, reception)).rejects.toThrow();
  });
});

describe("marketing: grupos e promoções", () => {
  it("monta os grupos e enxerga a cliente na base", async () => {
    const data = await m.marketing.getMarketingData();
    expect(Array.isArray(data.all)).toBe(true);
    expect(data.all.some((c) => c.name.includes("Camila"))).toBe(true);
    expect(typeof data.nowMs).toBe("number");
  });

  it("aniversariante do mês entra no grupo de aniversários", async () => {
    // Cria uma cliente cujo aniversário cai no mês corrente.
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const created = await m.clients.createClient(
      m.clientDto.createClientSchema.parse({
        name: "Aniversariante do Mês",
        phone: "41999990000",
        birthDate: `1995-${mm}-15`,
        lgpdConsent: true,
      }),
      owner,
    );

    const data = await m.marketing.getMarketingData();
    const found = data.birthdays.find((c) => c.id === created.id);
    expect(found).toBeTruthy();
    expect(found?.birthdayDay).toBe(15);
  });

  it("cria, edita e remove uma promoção", async () => {
    const promo = await m.marketing.createPromotion(
      { title: "Julho da amiga", message: "Oi, {nome}! Traga uma amiga.", active: true },
      owner,
    );
    expect(promo.title).toBe("Julho da amiga");

    const edited = await m.marketing.updatePromotion(promo.id, { title: "Agosto da amiga" });
    expect(edited.title).toBe("Agosto da amiga");
    expect(edited.message).toContain("{nome}"); // mensagem preservada

    await m.marketing.deletePromotion(promo.id);
    expect((await m.marketing.listPromotions()).find((p) => p.id === promo.id)).toBeUndefined();
  });
});
