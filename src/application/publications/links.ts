import { isTemplateClientSupported, TEMPLATE_CLIENTS, type TemplateClientId } from '../../shared/clients';
import type { PublicationDetail } from './index';

export type PublicationClientLink = {
  client: TemplateClientId;
  label: string;
  fileName: string;
  supported: boolean;
  url: string | null;
};

export type PublicationWithLinks = PublicationDetail & {
  links: PublicationClientLink[];
};

export function buildPublicationLinks(
  publication: PublicationDetail,
  baseUrl: string,
  ruleToken?: string,
): PublicationClientLink[] {
  const encodedSlug = encodeURIComponent(publication.slug);
  const encodedToken = ruleToken ? encodeURIComponent(ruleToken) : '';
  const hasCustomNodes = (publication.customBindings?.length ?? 0) > 0;
  const hasBindings = publication.bindings.length > 0 || hasCustomNodes;

  return publication.clients.map((client) => {
    const meta = TEMPLATE_CLIENTS[client];
    const supported = isTemplateClientSupported(client) && (!hasCustomNodes || meta.nodeAccess !== 'C');
    let url: string | null = null;

    if (supported && publication.access === 'public' && !hasBindings) {
      url = `${baseUrl}/p/${encodedSlug}/${meta.fileName}`;
    } else if (supported && publication.access === 'token' && encodedToken) {
      url = `${baseUrl}/t/${encodedToken}/${encodedSlug}/${meta.fileName}`;
    }

    return {
      client,
      label: meta.label,
      fileName: meta.fileName,
      supported,
      url,
    };
  });
}
