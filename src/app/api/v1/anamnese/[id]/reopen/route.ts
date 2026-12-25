import { idParamSchema } from "@/core/api/dto";
import { defineRoute } from "@/core/api/handler";
import { reopenForCorrection } from "@/modules/anamnese/anamnese.service";

/**
 * POST /api/v1/anamnese/:id/reopen — devolve à cliente uma ficha que ela já
 * enviou. A assinatura dela é descartada e precisa ser feita de novo.
 */
export const POST = defineRoute(
  { params: idParamSchema, roles: ["OWNER", "PRO"] },
  ({ params, session }) => reopenForCorrection(params.id, session),
);
