export interface SampleBoqSeedItem {
  item_no: string;
  division: string;
  description_ar: string;
  unit: string;
  quantity: number;
  material_cost: number;
  labor_cost: number;
  equipment_cost: number;
  subcontractor_cost: number;
}

const SAMPLE_CATEGORIES: Array<{
  division: string;
  prefix: string;
  titlePrefix: string;
  unit: string;
  baseQty: number;
  mat: number;
  lab: number;
  eqp: number;
  sub: number;
}> = [
  { division: "01", prefix: "01", titlePrefix: "أعمال تجهيز الموقع والمرافق المؤقتة", unit: "مقطوعية", baseQty: 1, mat: 18000, lab: 12000, eqp: 8000, sub: 0 },
  { division: "02", prefix: "02", titlePrefix: "أعمال الحفر والردم وإزالة المخلفات", unit: "م³", baseQty: 250, mat: 12, lab: 10, eqp: 28, sub: 0 },
  { division: "03", prefix: "03", titlePrefix: "أعمال الخرسانة المسلحة وحديد التسليح", unit: "م³", baseQty: 120, mat: 420, lab: 95, eqp: 45, sub: 0 },
  { division: "04", prefix: "04", titlePrefix: "أعمال المباني والبلوك الأسمنتي المعزول", unit: "م²", baseQty: 320, mat: 48, lab: 26, eqp: 4, sub: 0 },
  { division: "07", prefix: "07", titlePrefix: "أعمال العزل المائي والحراري للأسطح والأساسات", unit: "م²", baseQty: 280, mat: 55, lab: 22, eqp: 5, sub: 0 },
  { division: "09", prefix: "09", titlePrefix: "أعمال التشطيبات واللياسة والبلاط والدهانات", unit: "م²", baseQty: 400, mat: 72, lab: 38, eqp: 4, sub: 0 },
  { division: "22", prefix: "22", titlePrefix: "أعمال السباكة والتغذية والصرف الصحي", unit: "نقطة", baseQty: 45, mat: 310, lab: 140, eqp: 20, sub: 0 },
  { division: "23", prefix: "23", titlePrefix: "أعمال التكييف والتهوية المركزية", unit: "طن تبريد", baseQty: 24, mat: 2400, lab: 550, eqp: 250, sub: 0 },
  { division: "26", prefix: "26", titlePrefix: "أعمال الكهرباء والإنارة واللوحات", unit: "نقطة", baseQty: 80, mat: 220, lab: 95, eqp: 15, sub: 0 },
  { division: "28", prefix: "28", titlePrefix: "أعمال الإنذار ومكافحة الحريق", unit: "نقطة", baseQty: 30, mat: 380, lab: 150, eqp: 30, sub: 120 },
];

/**
 * Generates a realistic 60-item Saudi construction sample BOQ (Phase 2 Quick-Start).
 */
export function build60ItemSampleProject(): SampleBoqSeedItem[] {
  const items: SampleBoqSeedItem[] = [];
  for (let i = 0; i < 60; i++) {
    const cat = SAMPLE_CATEGORIES[i % SAMPLE_CATEGORIES.length]!;
    const subIdx = Math.floor(i / SAMPLE_CATEGORIES.length) + 1;
    items.push({
      item_no: `${cat.prefix}-${String(subIdx).padStart(2, "0")}`,
      division: cat.division,
      description_ar: `${cat.titlePrefix} — بند نموذجي رقم ${subIdx}`,
      unit: cat.unit,
      quantity: cat.baseQty + subIdx * 10,
      material_cost: cat.mat,
      labor_cost: cat.lab,
      equipment_cost: cat.eqp,
      subcontractor_cost: cat.sub,
    });
  }
  return items;
}
