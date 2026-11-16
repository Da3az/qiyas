/**
 * Content pools for the generator.
 *
 * Everything here is synthetic. Names are assembled from common given-name and
 * family-name components rather than copied from anywhere, and the
 * institutions are invented — a real bank's name on a fabricated receipt would
 * imply a document that institution never issued. No production, client or
 * real personally-identifiable data is in this repository, and this file is
 * the only place where that rule could plausibly be broken.
 */

export const ARABIC_GIVEN_NAMES: readonly string[] = [
  'محمد',
  'عبدالله',
  'عبدالرحمن',
  'أحمد',
  'خالد',
  'سلطان',
  'فهد',
  'ماجد',
  'نواف',
  'بندر',
  'سعود',
  'تركي',
  'عمر',
  'يوسف',
  'إبراهيم',
  'مشعل',
  'فاطمة',
  'نورة',
  'سارة',
  'مريم',
  'هيفاء',
  'لطيفة',
  'منى',
  'ريم',
  'أسماء',
  'جواهر',
];

export const ARABIC_FAMILY_NAMES: readonly string[] = [
  'القحطاني',
  'العتيبي',
  'الغامدي',
  'الشهري',
  'الحربي',
  'الدوسري',
  'المطيري',
  'الزهراني',
  'السبيعي',
  'العنزي',
  'البقمي',
  'الشمري',
  'الرشيدي',
  'الخالدي',
  'المالكي',
  'الصاعدي',
  'الجهني',
  'العمري',
];

export const ENGLISH_GIVEN_NAMES: readonly string[] = [
  'Mohammed',
  'Abdullah',
  'Abdulrahman',
  'Ahmed',
  'Khalid',
  'Sultan',
  'Fahad',
  'Majed',
  'Nawaf',
  'Bandar',
  'Omar',
  'Youssef',
  'Ibrahim',
  'Fatimah',
  'Noura',
  'Sarah',
  'Maryam',
  'Latifah',
  'Mona',
  'Reem',
  'James',
  'Eleanor',
  'Thomas',
  'Priya',
  'Daniel',
  'Hannah',
];

export const ENGLISH_FAMILY_NAMES: readonly string[] = [
  'Al-Qahtani',
  'Al-Otaibi',
  'Al-Ghamdi',
  'Al-Shehri',
  'Al-Harbi',
  'Al-Dosari',
  'Al-Mutairi',
  'Al-Zahrani',
  'Al-Subaie',
  'Al-Anazi',
  'Whitaker',
  'Castellanos',
  'Okonkwo',
  'Nakamura',
  'Lindqvist',
  'Fernandes',
];

/**
 * A few names are long on purpose, to exercise text wrapping on the narrow
 * templates. A name that wraps across two lines is the one case where exact
 * string equality is the wrong comparator, which is why the two name fields
 * are the only ones with a similarity tolerance.
 */
export const LONG_NAME_SUFFIXES: readonly string[] = [
  'بن عبدالعزيز بن عبدالرحمن',
  'بن محمد بن عبدالله',
];

export const LONG_NAME_SUFFIXES_EN: readonly string[] = [
  'bin Abdulaziz bin Abdulrahman',
  'bin Mohammed bin Abdullah',
];

/** Invented institutions. None of these is a real bank. */
export interface Institution {
  ar: string;
  en: string;
  /** The two-letter IBAN country this institution issues in. */
  ibanCountry: 'SA' | 'AE' | 'KW' | 'BH' | 'QA' | 'EG';
}

export const INSTITUTIONS: readonly Institution[] = [
  { ar: 'بنك الواحة التجاري', en: 'Oasis Commercial Bank', ibanCountry: 'SA' },
  { ar: 'مصرف النخيل', en: 'Nakheel Bank', ibanCountry: 'SA' },
  { ar: 'بنك السارية', en: 'Sariyah Bank', ibanCountry: 'SA' },
  { ar: 'البنك الأول للخليج', en: 'First Gulf Union Bank', ibanCountry: 'AE' },
  { ar: 'بنك الدانة', en: 'Danah Bank', ibanCountry: 'BH' },
  { ar: 'مصرف اللؤلؤة', en: 'Pearl Financial Bank', ibanCountry: 'QA' },
  { ar: 'بنك الكوثر', en: 'Kawthar Bank', ibanCountry: 'KW' },
  { ar: 'بنك النيل الأهلي', en: 'Nile National Bank', ibanCountry: 'EG' },
];

export const CITIES: readonly { ar: string; en: string }[] = [
  { ar: 'الرياض', en: 'Riyadh' },
  { ar: 'جدة', en: 'Jeddah' },
  { ar: 'الدمام', en: 'Dammam' },
  { ar: 'مكة المكرمة', en: 'Makkah' },
  { ar: 'المدينة المنورة', en: 'Madinah' },
  { ar: 'أبها', en: 'Abha' },
  { ar: 'تبوك', en: 'Tabuk' },
  { ar: 'الخبر', en: 'Khobar' },
];

/**
 * Purpose codes, the short narration mode.
 *
 * Scored by exact match, because that is what the printed string is: a closed
 * token. Half of these print the bare code and half print the code beside a
 * short label, so the field is not trivially a four-letter lookup.
 */
export interface PurposeCode {
  code: string;
  ar: string;
  en: string;
}

export const PURPOSE_CODES: readonly PurposeCode[] = [
  { code: 'SALA', ar: 'رواتب', en: 'Salary' },
  { code: 'RENT', ar: 'إيجار', en: 'Rent' },
  { code: 'GDDS', ar: 'سلع', en: 'Goods' },
  { code: 'SUPP', ar: 'موردين', en: 'Supplier payment' },
  { code: 'CHAR', ar: 'تبرعات', en: 'Charitable donation' },
  { code: 'EDUC', ar: 'مصاريف دراسية', en: 'Education fees' },
  { code: 'MEDC', ar: 'نفقات طبية', en: 'Medical expenses' },
  { code: 'TAXS', ar: 'ضرائب', en: 'Taxes' },
  { code: 'LOAN', ar: 'سداد قرض', en: 'Loan repayment' },
  { code: 'INTC', ar: 'تحويل داخلي', en: 'Intra-company transfer' },
  { code: 'TRAD', ar: 'تسوية تجارية', en: 'Trade settlement' },
  { code: 'UTIL', ar: 'فواتير خدمات', en: 'Utility bill' },
];

/**
 * Free-text narration fragments, the judge-scored mode.
 *
 * Assembled from a subject, an object and an optional qualifier so the
 * resulting sentence is not drawn from a fixed list the model could memorise
 * across repeats — which would make the judge's agreement figure optimistic
 * for the wrong reason.
 */
export const FREE_TEXT_SUBJECTS: Readonly<Record<'ar' | 'en', readonly string[]>> = {
  ar: [
    'دفعة أولى عن',
    'تسوية نهائية لـ',
    'دفعة شهرية عن',
    'مستحقات متأخرة عن',
    'تعويض عن',
    'مقابل خدمات',
    'سداد جزئي عن',
  ],
  en: [
    'First instalment for',
    'Final settlement of',
    'Monthly payment for',
    'Outstanding balance on',
    'Reimbursement for',
    'Payment against services for',
    'Partial settlement of',
  ],
};

export const FREE_TEXT_OBJECTS: Readonly<Record<'ar' | 'en', readonly string[]>> = {
  ar: [
    'عقد التوريد رقم',
    'أعمال الصيانة للعقار رقم',
    'الاستشارات الهندسية للمشروع',
    'شحنة المواد الخام',
    'رسوم التسجيل الدراسي',
    'فاتورة الخدمات الطبية',
    'إيجار المستودع',
    'أعمال التشغيل والصيانة',
  ],
  en: [
    'supply contract no.',
    'maintenance works at unit',
    'engineering consultancy on project',
    'the raw materials shipment',
    'tuition registration fees',
    'the medical services invoice',
    'warehouse lease',
    'operations and maintenance works',
  ],
};

export const FREE_TEXT_QUALIFIERS: Readonly<Record<'ar' | 'en', readonly string[]>> = {
  ar: ['بعد خصم الضريبة', 'حسب الاتفاق الموقع', 'بموجب أمر الشراء', 'على أن تسدد البقية لاحقاً', ''],
  en: [
    'net of tax',
    'as per the signed agreement',
    'under the purchase order',
    'with the balance to follow',
    '',
  ],
};

/** Printed field labels per template language. */
export const LABELS = {
  ar: {
    title: 'إشعار تحويل',
    subtitle: 'إشعار تحويل مالي',
    reference: 'الرقم المرجعي',
    valueDate: 'تاريخ القيمة',
    amount: 'المبلغ',
    currency: 'العملة',
    sender: 'المحوّل',
    senderName: 'اسم المحوّل',
    senderAccount: 'حساب المحوّل',
    beneficiary: 'المستفيد',
    beneficiaryName: 'اسم المستفيد',
    beneficiaryAccount: 'حساب المستفيد',
    beneficiaryIban: 'رقم الآيبان',
    narration: 'الغرض',
    fees: 'الرسوم',
    transfer_fee: 'رسوم التحويل',
    vat: 'ضريبة القيمة المضافة',
    swift_fee: 'رسوم سويفت',
    correspondent_fee: 'رسوم البنك المراسل',
    totalFees: 'إجمالي الرسوم',
    totalDebited: 'إجمالي المخصوم',
    footer: 'هذا إشعار آلي ولا يحتاج إلى توقيع',
  },
  en: {
    title: 'Transfer Advice',
    subtitle: 'Funds Transfer Advice',
    reference: 'Reference',
    valueDate: 'Value Date',
    amount: 'Amount',
    currency: 'Currency',
    sender: 'Remitter',
    senderName: 'Remitter Name',
    senderAccount: 'Remitter Account',
    beneficiary: 'Beneficiary',
    beneficiaryName: 'Beneficiary Name',
    beneficiaryAccount: 'Beneficiary Account',
    beneficiaryIban: 'IBAN',
    narration: 'Purpose',
    fees: 'Charges',
    transfer_fee: 'Transfer Fee',
    vat: 'VAT',
    swift_fee: 'SWIFT Fee',
    correspondent_fee: 'Correspondent Bank Fee',
    totalFees: 'Total Charges',
    totalDebited: 'Total Debited',
    footer: 'This is a system-generated advice and requires no signature.',
  },
} as const;
