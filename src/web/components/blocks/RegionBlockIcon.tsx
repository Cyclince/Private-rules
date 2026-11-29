import { useMemo } from 'react';
import { regionIconKeywords } from '../../lib/region-icon-keywords';
import { BlockIcon } from './BlockIcon';

type RegionBlockIconProps = Parameters<typeof BlockIcon>[0];

/**
 * Node-pool / policy-group icon (B4-W2a): `BlockIcon` plus region-code matching. The keyword
 * builder lives in `lib/region-icon-keywords.ts` so the region tables stay out of other chunks.
 */
export function RegionBlockIcon({ name, region, ...rest }: RegionBlockIconProps) {
  const extraKeywords = useMemo(() => regionIconKeywords(name, region), [name, region]);
  return <BlockIcon {...rest} name={name} region={region} extraKeywords={extraKeywords} />;
}
