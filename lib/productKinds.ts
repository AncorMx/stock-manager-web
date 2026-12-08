export type ProductKind = 'perfume' | 'tecnologia' | 'otro';
export type Gender = 'dama' | 'caballero' | 'unisex';

export const PRODUCT_KINDS: { id: ProductKind; label: string; plural: string }[] = [
  { id: 'perfume', label: 'Perfume', plural: 'Perfumes' },
  { id: 'tecnologia', label: 'Tecnología', plural: 'Tecnología' },
  { id: 'otro', label: 'Otro', plural: 'Otros' },
];

export const GENDERS: { id: Gender; label: string }[] = [
  { id: 'dama', label: 'Dama' },
  { id: 'caballero', label: 'Caballero' },
  { id: 'unisex', label: 'Unisex' },
];

/** Los productos sin tipo (antes de instalar los tipos) son perfumes */
export const kindOf = (p: { kind?: string | null }): ProductKind =>
  p.kind === 'tecnologia' || p.kind === 'otro' ? p.kind : 'perfume';

export const kindLabel = (kind?: string | null) =>
  PRODUCT_KINDS.find((k) => k.id === kind)?.label ?? 'Perfume';

export const genderLabel = (gender?: string | null) => GENDERS.find((g) => g.id === gender)?.label ?? null;

/** "Marca · 100 ml · Dama" para perfumes, "Marca · Tecnología" para lo demás */
export function productSubtitle(
  p: { kind?: string | null; size_ml?: number | null; gender?: string | null },
  brand: string | null | undefined
): string {
  const parts: string[] = [brand ?? 'Sin marca'];
  if (kindOf(p) === 'perfume') {
    if (p.size_ml) parts.push(`${p.size_ml} ml`);
    const g = genderLabel(p.gender);
    if (g) parts.push(g);
  } else {
    parts.push(kindLabel(kindOf(p)));
  }
  return parts.join(' · ');
}
