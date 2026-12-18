import { findModel, VISION_CATALOGUE, type VisionService } from './models.ts';
import { VisionServiceError } from './provider.ts';

const modelName = (model: string): string => findModel(model)?.name ?? model;

/** Why a photo could not be checked, in words that fit after "Could not check this photo:". */
export function checkFailureText(error: VisionServiceError, service: VisionService, model: string): string {
  const { name } = VISION_CATALOGUE[service];
  switch (error.kind) {
    case 'key':
      return `the ${name} API key was not accepted. Check it in Settings.`;
    case 'credit':
      return `the ${name} account is out of credit.`;
    case 'model':
      return `the ${name} key cannot use ${modelName(model)}. Pick another model in Settings.`;
    case 'busy':
      return `${name} is limiting requests right now.`;
    case 'unreachable':
      return `${name} could not be reached.`;
    default:
      return `${name} answered with an error${error.status ? ` (${error.status})` : ''}.`;
  }
}

/** Why a key did not pass its check, as a sentence for Settings. */
export function keyCheckText(error: VisionServiceError, service: VisionService, model: string): string {
  const { name } = VISION_CATALOGUE[service];
  switch (error.kind) {
    case 'key':
      return 'That key was not accepted.';
    case 'credit':
      return `This ${name} account is out of credit.`;
    case 'model':
      return `This key cannot use ${modelName(model)}.`;
    case 'busy':
      return `${name} is limiting requests right now. Try again in a minute.`;
    case 'unreachable':
      return 'Could not reach the service. Check your connection and try again.';
    default:
      return `The service answered with an error${error.status ? ` (${error.status})` : ''}.`;
  }
}
