import { normalizeForSearch } from "@/core/utils/text";
import type { AnamneseSignatureBlock } from "./anamnese.dto";
import { RESPONSIBLE_PROFESSIONAL } from "./anamnese.questions";

/**
 * Quem pode aparecer como profissional numa ficha assinada.
 *
 * O documento precisa trazer o nome de quem de fato atendeu. A proprietária
 * assina com a identificação completa de responsável técnica; as demais, com o
 * próprio nome e o CNPJ do studio, que é quem responde pelo atendimento.
 */

export interface SignerOption {
  /** `null` quando quem assina tem login, mas não está na lista de profissionais. */
  professionalId: string | null;
  identity: AnamneseSignatureBlock["professional"];
}

export interface SigningProfessional {
  id: string;
  name: string;
  /** Vinculada ao login da proprietária. */
  isOwner: boolean;
  /** Vinculada ao login de quem está usando o app agora. */
  isCurrentUser: boolean;
}

const responsibleIdentity: SignerOption["identity"] = { ...RESPONSIBLE_PROFESSIONAL };

function professionalIdentity(name: string): SignerOption["identity"] {
  return {
    name,
    title: "Profissional",
    documentLabel: "CNPJ do studio",
    document: RESPONSIBLE_PROFESSIONAL.document,
  };
}

/** Monta as opções, com a de quem está usando o app em primeiro lugar. */
export function buildSignerOptions(
  user: { name: string; role: string },
  professionals: SigningProfessional[],
): SignerOption[] {
  const userIsOwner = user.role === "OWNER";

  // O vínculo com o login só existe para quem veio do cadastro inicial. O nome
  // igual serve de reserva — senão a mesma pessoa apareceria duas vezes na lista.
  const sameName = professionals.find(
    (p) => !p.isOwner && normalizeForSearch(p.name) === normalizeForSearch(user.name),
  );
  const onlyOne = professionals.length === 1 ? professionals[0] : undefined;
  const ownerId =
    professionals.find((p) => p.isOwner)?.id ??
    (userIsOwner ? (sameName ?? onlyOne)?.id : undefined);

  const options = professionals.map((p) => ({
    professionalId: p.id,
    identity: p.id === ownerId ? responsibleIdentity : professionalIdentity(p.name),
  }));

  const current =
    professionals.find((p) => p.isCurrentUser) ??
    (userIsOwner ? professionals.find((p) => p.id === ownerId) : sameName);

  if (!current) {
    return [
      {
        professionalId: null,
        identity: userIsOwner ? responsibleIdentity : professionalIdentity(user.name),
      },
      ...options,
    ];
  }

  return [
    ...options.filter((option) => option.professionalId === current.id),
    ...options.filter((option) => option.professionalId !== current.id),
  ];
}
