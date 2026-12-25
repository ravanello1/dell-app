import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/core/api/errors";
import type { SessionUser } from "@/core/auth/session";
import { listSigningProfessionals } from "@/modules/agenda/agenda.service";
import { resolveSessionUser } from "@/modules/auth/auth.service";
import { findClientById } from "@/modules/clients/client.repository";
import { missingAnswers } from "./anamnese.answers";
import {
  buildSignatureSnapshot,
  toAnamneseDto,
  toAnamneseListItem,
  toPublicAnamneseDto,
  type AnamneseDto,
  type AnamneseListItem,
  type AnswersInput,
  type PublicAnamneseDto,
  type PublicAnamneseState,
  type SaveAnamneseInput,
  type SignAnamneseInput,
  type SubmitPublicInput,
} from "./anamnese.dto";
import * as repository from "./anamnese.repository";
import { buildSignerOptions, type SignerOption } from "./anamnese.signers";
import { anamneseLinkToken, hashAnamneseToken, PUBLIC_LINK_TTL_MS } from "./anamnese.token";
import { procedureLabels } from "./anamnese.questions";
import { sendToRoles } from "@/modules/notifications/push.service";
import type { AnamneseProcedure, AnamneseRow } from "./anamnese.schema";

/**
 * Regras da anamnese.
 *
 * Quatro decisões moram aqui:
 *
 * 1. É dado de saúde. Só OWNER e PRO acessam — a recepção não vê nem gerencia,
 *    igual às observações de saúde da cliente. A checagem é uma porta única por
 *    onde toda operação passa.
 *
 * 2. Ficha assinada é imutável. Assinar transforma o rascunho num documento;
 *    depois disso, corrigir é criar uma ficha nova, não reescrever a antiga.
 *
 * 3. Histórico por cliente. Cada ficha nova preserva as anteriores. A "vigente"
 *    é simplesmente a mais recente.
 *
 * 4. O que a cliente assinou é dela. Depois que ela envia pelo link, ninguém
 *    edita as respostas — nem o studio. Para corrigir, a ficha é reaberta, a
 *    assinatura dela cai, e ela assina de novo o que ficou escrito.
 */

const CLIENT_ALREADY_SIGNED =
  "A cliente já respondeu e assinou esta ficha, então as respostas dela não podem ser alteradas. " +
  "Confira o que ela enviou; se algo estiver errado, use “Reabrir para correção”.";

/** Nenhuma ficha é assinada com pergunta em branco: sem resposta não é "não". */
function assertComplete(procedure: AnamneseProcedure, answers: AnswersInput): void {
  const missing = missingAnswers(procedure, answers).length;
  if (missing === 0) return;
  throw new BadRequestError(
    missing === 1
      ? "Falta responder 1 pergunta antes de assinar."
      : `Falta responder ${missing} perguntas antes de assinar.`,
  );
}

/** A porta única de acesso: anamnese é dado clínico, recepção não entra. */
function assertCanAccess(user: SessionUser): void {
  if (user.role !== "OWNER" && user.role !== "PRO") {
    throw new ForbiddenError("Seu perfil não tem acesso às fichas de anamnese.");
  }
}

async function requireClient(clientId: string) {
  const client = await findClientById(clientId);
  if (!client) throw new NotFoundError("Cliente");
  return client;
}

async function requireForm(id: string): Promise<AnamneseRow> {
  const row = await repository.findById(id);
  if (!row) throw new NotFoundError("Anamnese");
  return row;
}

export async function listByClient(
  clientId: string,
  user: SessionUser,
): Promise<AnamneseListItem[]> {
  assertCanAccess(user);
  await requireClient(clientId);
  const rows = await repository.listByClient(clientId);
  return rows.map(toAnamneseListItem);
}

export async function getById(
  id: string,
  user: SessionUser,
  options: { withSignatures?: boolean } = {},
): Promise<AnamneseDto> {
  assertCanAccess(user);
  const row = await requireForm(id);
  return toAnamneseDto(row, options);
}

/**
 * Cria uma ficha nova para a cliente. Se já houver um rascunho aberto, devolve
 * ele em vez de abrir outro — dois rascunhos vazios só confundiriam. Para
 * refazer uma ficha já assinada, criar uma nova é o caminho certo.
 */
export async function createForClient(
  clientId: string,
  procedure: AnamneseProcedure,
  user: SessionUser,
): Promise<AnamneseDto> {
  assertCanAccess(user);
  await requireClient(clientId);

  const openDraft = await repository.findOpenDraftByClient(clientId, procedure);
  if (openDraft) return toAnamneseDto(openDraft);

  const row = await repository.insert({ clientId, procedure, createdBy: user.id, answers: {} });
  return toAnamneseDto(row);
}

export async function saveDraft(
  id: string,
  input: SaveAnamneseInput,
  user: SessionUser,
): Promise<AnamneseDto> {
  assertCanAccess(user);
  const row = await requireForm(id);

  if (row.status === "SIGNED") {
    throw new BadRequestError(
      "Esta ficha já foi assinada e não pode ser alterada. Crie uma nova anamnese para atualizar.",
    );
  }

  if (row.clientSubmittedAt) throw new ConflictError(CLIENT_ALREADY_SIGNED);

  const updated = await repository.updateDraft(
    id,
    {
      ...(input.answers !== undefined && { answers: input.answers }),
      ...(input.observations !== undefined && { observations: input.observations }),
    },
    { submittedAt: null },
  );
  // Corrida: alguém assinou entre a leitura e a escrita.
  if (!updated) throw new ConflictError(CLIENT_ALREADY_SIGNED);

  return toAnamneseDto(updated);
}

/**
 * Quem pode assinar como profissional, com quem está usando o app em primeiro.
 * A tela mostra o nome antes da assinatura, e `sign` usa a mesma lista — o que
 * se vê é o que vai para o documento.
 */
export async function listSigners(user: SessionUser): Promise<SignerOption[]> {
  assertCanAccess(user);
  const professionals = await listSigningProfessionals();

  return buildSignerOptions(
    user,
    await Promise.all(
      professionals.map(async (professional) => {
        const login = professional.userId ? await resolveSessionUser(professional.userId) : null;
        return {
          id: professional.id,
          name: professional.name,
          isOwner: login?.role === "OWNER",
          isCurrentUser: professional.userId === user.id,
        };
      }),
    ),
  );
}

async function requireSigner(
  professionalId: string | undefined,
  user: SessionUser,
): Promise<SignerOption> {
  const signers = await listSigners(user);
  const signer = professionalId
    ? signers.find((option) => option.professionalId === professionalId)
    : signers[0];
  if (!signer) throw new NotFoundError("Profissional");
  return signer;
}

/**
 * Assina a ficha. Congela a identidade de cliente e profissional no momento —
 * para o documento não mudar se um cadastro for editado depois — e grava as duas
 * assinaturas. A partir daqui a ficha é imutável.
 *
 * Há dois caminhos, e eles não se misturam: ou a cliente já assinou pelo link, e
 * a profissional só contra-assina o que está gravado; ou as duas assinam agora,
 * na mesma tela, sobre as respostas que estão nela.
 */
export async function sign(
  id: string,
  input: SignAnamneseInput,
  user: SessionUser,
): Promise<AnamneseDto> {
  assertCanAccess(user);
  const row = await requireForm(id);

  if (row.status === "SIGNED") {
    throw new BadRequestError("Esta ficha já está assinada.");
  }

  const clientSignedByLink = row.clientSubmittedAt !== null;
  const answers = input.answers ?? toAnamneseDto(row).answers;

  if (clientSignedByLink) {
    // Uma tela aberta antes do envio da cliente chegaria aqui com respostas
    // velhas. Recusar é o certo: ela assinou outra coisa.
    if (
      input.answers !== undefined ||
      input.observations !== undefined ||
      input.clientSignature !== undefined
    ) {
      throw new ConflictError(CLIENT_ALREADY_SIGNED);
    }
  } else {
    if (!input.clientSignature) throw new BadRequestError("Falta a assinatura da cliente.");
    assertComplete(row.procedure, answers);
  }

  const client = await requireClient(row.clientId);
  const signer = await requireSigner(input.professionalId, user);

  const updated = await repository.updateDraft(
    id,
    {
      status: "SIGNED",
      ...(!clientSignedByLink && {
        answers,
        ...(input.observations !== undefined && { observations: input.observations }),
        clientSignature: input.clientSignature,
      }),
      professionalSignature: input.professionalSignature,
      professionalId: signer.professionalId,
      signedSnapshot: buildSignatureSnapshot(client, signer.identity),
      signedAt: new Date(),
      // O hash do link fica: com a ficha assinada ele não preenche nem mostra
      // resposta nenhuma, só diz à cliente que está tudo certo.
    },
    { submittedAt: row.clientSubmittedAt },
  );
  if (!updated) {
    throw new ConflictError("Esta ficha mudou enquanto você assinava. Confira de novo e assine.");
  }

  return toAnamneseDto(updated, { withSignatures: true });
}

/**
 * Reabre uma ficha que a cliente já enviou, para corrigir uma resposta. As
 * respostas continuam lá, mas a assinatura dela cai: o que mudar precisa ser
 * assinado de novo, pelo mesmo link ou no studio.
 */
export async function reopenForCorrection(id: string, user: SessionUser): Promise<AnamneseDto> {
  assertCanAccess(user);
  const row = await requireForm(id);

  if (row.status === "SIGNED") {
    throw new BadRequestError(
      "Esta ficha já foi assinada pelas duas. Para corrigir, crie uma nova anamnese.",
    );
  }
  if (!row.clientSubmittedAt) {
    throw new BadRequestError("A cliente ainda não enviou esta ficha; ela já está aberta.");
  }

  const updated = await repository.updateDraft(
    id,
    { clientSignature: null, clientSubmittedAt: null },
    { submittedAt: row.clientSubmittedAt },
  );
  if (!updated) throw new ConflictError("Esta ficha mudou agora há pouco. Confira de novo.");

  return toAnamneseDto(updated);
}

// ── Link público (preenchimento remoto pela cliente) ─────────────────────────

/**
 * Gera o link público de uma ficha em rascunho e devolve o token cru — que só
 * existe aqui e na URL enviada à cliente. No banco fica só o hash. Pedir de novo
 * devolve o mesmo link com mais 7 dias: o que a cliente já recebeu segue valendo.
 */
export async function createPublicLink(
  id: string,
  user: SessionUser,
): Promise<{ token: string; client: { name: string; phone: string } }> {
  assertCanAccess(user);
  const row = await requireForm(id);

  if (row.status === "SIGNED") {
    throw new BadRequestError("Esta ficha já está assinada — não há o que preencher.");
  }

  const client = await requireClient(row.clientId);
  const { token, hash } = anamneseLinkToken(id);

  const updated = await repository.updateDraft(id, {
    publicTokenHash: hash,
    publicTokenExpiresAt: new Date(Date.now() + PUBLIC_LINK_TTL_MS),
  });
  if (!updated) throw new BadRequestError("Esta ficha já está assinada.");

  return { token, client: { name: client.name, phone: client.phone } };
}

/**
 * Lê a ficha a partir do token do link, para a página pública. Não exige sessão:
 * o token é a credencial, e dá acesso a esta ficha e só a ela.
 */
export async function getPublicByToken(token: string): Promise<PublicAnamneseDto> {
  const row = await repository.findByTokenHash(hashAnamneseToken(token));
  if (!row) throw new NotFoundError("Link");

  const client = await requireClient(row.clientId);
  const firstName = client.name.trim().split(/\s+/)[0] ?? client.name;

  const expired =
    !row.publicTokenExpiresAt || row.publicTokenExpiresAt.getTime() < Date.now();

  let state: PublicAnamneseState;
  if (row.status === "SIGNED") state = "SIGNED";
  else if (row.clientSubmittedAt) state = "SUBMITTED";
  else if (expired) state = "EXPIRED";
  else state = "FILLABLE";

  return toPublicAnamneseDto(row, state, firstName);
}

/**
 * Recebe o preenchimento e a assinatura da cliente pelo link. Guarda tudo no
 * rascunho e marca `clientSubmittedAt`; a ficha só vira documento quando a
 * profissional contra-assina no studio. Recusa link expirado, já enviado ou já
 * assinado — de propósito, para o link não ser reusado para alterar depois.
 */
export async function submitPublicByToken(
  token: string,
  input: SubmitPublicInput,
): Promise<{ clientFirstName: string }> {
  const row = await repository.findByTokenHash(hashAnamneseToken(token));
  if (!row) throw new NotFoundError("Link");

  if (row.status === "SIGNED") {
    throw new BadRequestError("Esta ficha já foi finalizada.");
  }
  if (row.clientSubmittedAt) {
    throw new BadRequestError("Esta ficha já foi enviada. Obrigada!");
  }
  if (!row.publicTokenExpiresAt || row.publicTokenExpiresAt.getTime() < Date.now()) {
    throw new BadRequestError("Este link expirou. Peça um novo ao studio.");
  }

  assertComplete(row.procedure, input.answers);

  // Antes de gravar: uma falha aqui depois da escrita diria à cliente que deu
  // errado uma ficha que já estava salva.
  const client = await requireClient(row.clientId);
  const firstName = client.name.trim().split(/\s+/)[0] ?? client.name;

  const updated = await repository.updateDraft(
    row.id,
    {
      answers: input.answers,
      // `null` é a cliente apagando a observação — ela assina o que está vendo.
      observations: input.observations ?? null,
      clientSignature: input.clientSignature,
      clientSubmittedAt: new Date(),
    },
    { submittedAt: null },
  );
  if (!updated) throw new BadRequestError("Esta ficha já foi enviada. Obrigada!");

  // Avisa a profissional no celular. Nunca deixa uma falha de push derrubar o
  // envio da cliente — o que importa é a ficha ter sido salva.
  try {
    await sendToRoles(["OWNER", "PRO"], {
      title: "Anamnese recebida ✍️",
      body: `${firstName} devolveu a ficha de ${procedureLabels[row.procedure]} assinada. Confira e contra-assine.`,
      url: `/clientes/${row.clientId}/anamnese/${row.id}`,
      tag: `anamnese-${row.id}`,
    });
  } catch (error) {
    console.error("[anamnese] falha ao notificar envio:", error);
  }

  return { clientFirstName: firstName };
}

/** Descarta um rascunho. Ficha assinada não se apaga por aqui — é documento. */
export async function discardDraft(id: string, user: SessionUser): Promise<void> {
  assertCanAccess(user);
  const row = await requireForm(id);
  if (row.status === "SIGNED") {
    throw new BadRequestError("Uma ficha assinada não pode ser descartada.");
  }
  const removed = await repository.deleteDraft(id);
  if (!removed) throw new NotFoundError("Anamnese");
}
