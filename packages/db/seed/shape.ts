import type { StaffRole } from '../src';

export interface ClinicShape {
  name: string;
  /** IANA name. */
  timeZone: string;
  city: string;
  region: string;
  postalCode: string;
  areaCode: string;
}

export interface StaffShape {
  /** The part of the address before the @. */
  login: string;
  /** `clinic` is a position in the group's list of clinics. */
  roles: readonly { clinic: number; role: StaffRole }[];
}

export interface PayerShape {
  /** Short and stable. The payer's ID comes from it. */
  code: string;
  name: string;
}

export interface GroupShape {
  slug: string;
  name: string;
  clinics: readonly ClinicShape[];
  staff: readonly StaffShape[];
  /** System admins. Only Wardline's own group has any. */
  operators?: readonly string[];
  /** The insurers that the group's patients are covered by. Without any, nobody is insured. */
  payers?: readonly PayerShape[];
  /** How many patients to invent. They are spread over the group's clinics. */
  patients: number;
  /** The first patients get a portal account each, with these addresses. */
  portalLogins?: readonly string[];
}

/**
 * What a clinic bills for. The codes and the prices are invented, like every code set here:
 * they are no real code set, and nobody's real fees. Prices are whole cents.
 */
export const PRICE_LIST = [
  { code: 'OV-10', description: 'Office visit, 10 minutes', unitPriceCents: 6_500 },
  { code: 'OV-20', description: 'Office visit, 20 minutes', unitPriceCents: 12_500 },
  { code: 'OV-40', description: 'Office visit, 40 minutes', unitPriceCents: 21_000 },
  { code: 'NEW-PT', description: 'First visit of a new patient', unitPriceCents: 18_000 },
  { code: 'VAC.ADMIN', description: 'Giving a vaccine', unitPriceCents: 2_800 },
  { code: 'VAC.FLU', description: 'Influenza vaccine, one dose', unitPriceCents: 3_500 },
  { code: 'LAB.DRAW', description: 'Taking a blood sample', unitPriceCents: 1_900 },
  { code: 'ECG', description: 'Electrocardiogram, recorded at rest', unitPriceCents: 7_400 },
  { code: 'WOUND.CARE', description: 'Cleaning and dressing a wound', unitPriceCents: 9_200 },
  { code: 'FORM', description: 'Filling in a form for the patient', unitPriceCents: 2_500 },
] as const;

/** How much to build. The seed turns this into rows, and invents the people. */
export interface Shape {
  /** Changing it changes every generated name and ID. */
  seed: string;
  /** Everyone signs in with this. */
  password: string;
  groups: readonly GroupShape[];
}

const everyRoleAt = (clinic: number): StaffShape[] =>
  (['physician', 'nurse', 'front_desk', 'billing', 'clinic_admin'] as const).map((role) => ({
    login: role.replace('_', '-'),
    roles: [{ clinic, role }],
  }));

/** What `docker compose up`, the README's sign-in table and the end-to-end tests rely on. */
export const SMALL: Shape = {
  seed: 'wardline-small-1',
  password: 'wardline-demo',
  groups: [
    {
      slug: 'north-shore',
      name: 'North Shore Health',
      clinics: [
        {
          name: 'Lakeview Clinic',
          timeZone: 'America/Chicago',
          city: 'Chicago',
          region: 'IL',
          postalCode: '60601',
          areaCode: '312',
        },
        {
          name: 'Harbor Point Clinic',
          timeZone: 'America/New_York',
          city: 'Boston',
          region: 'MA',
          postalCode: '02108',
          areaCode: '617',
        },
      ],
      staff: [
        ...everyRoleAt(0),
        // Without these, nobody could register or treat a patient at the second clinic.
        { login: 'front-desk.harbor', roles: [{ clinic: 1, role: 'front_desk' }] },
        {
          login: 'physician.harbor',
          roles: [
            { clinic: 1, role: 'physician' },
            { clinic: 1, role: 'clinic_admin' },
          ],
        },
      ],
      // Invented, like the street names, so that no policy names a real insurer.
      payers: [
        { code: 'EMBERWICK', name: 'Emberwick Mutual' },
        { code: 'LARKHOLLOW', name: 'Larkhollow Health Plan' },
        { code: 'QUILLHAVEN', name: 'Quillhaven Assurance' },
        { code: 'SABLEBROOK', name: 'Sablebrook Cooperative' },
        { code: 'TINDLEWOOD', name: 'Tindlewood Public Plan' },
      ],
      patients: 20,
      portalLogins: ['patient'],
    },
    {
      slug: 'cedar-valley',
      name: 'Cedar Valley Clinics',
      clinics: [
        {
          name: 'Cedar Valley Family Practice',
          timeZone: 'America/Denver',
          city: 'Denver',
          region: 'CO',
          postalCode: '80202',
          areaCode: '303',
        },
      ],
      staff: everyRoleAt(0),
      payers: [
        { code: 'MOSSGATE', name: 'Mossgate Mutual' },
        { code: 'WRENFOLD', name: 'Wrenfold Health Plan' },
        { code: 'PENNYWHISTLE', name: 'Pennywhistle Assurance' },
        { code: 'JUNIPER', name: 'Juniper Hollow Cooperative' },
      ],
      patients: 10,
      portalLogins: ['patient'],
    },
    {
      // Sign-in looks for operators in the group with this slug.
      slug: 'wardline-operations',
      name: 'Wardline operations',
      clinics: [],
      staff: [],
      operators: ['system-admin'],
      patients: 0,
    },
  ],
};
