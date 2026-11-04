import type { PatientFieldGroup, PatientHistoryGroup, PatientSex } from '@wardline/contracts';
import type { Permission } from '@wardline/permissions';
import { ApiError, SelectField, TextField } from '@wardline/ui';
import { useState } from 'react';
import type { EditableGroup } from './api';

/** Every field group in the order the patient page shows them, with the words for each. */
export const GROUP_LABELS: Record<PatientFieldGroup, string> = {
  identity: 'Name and date of birth',
  demographics: 'Sex and language',
  contact: 'Contact details',
  insurance: 'Insurance',
  allergies: 'Allergies',
};
export const GROUPS = Object.keys(GROUP_LABELS) as PatientFieldGroup[];

/** The history also tells of the files in the chart, which are no field group of the record. */
export const HISTORY_GROUP_LABELS: Record<PatientHistoryGroup, string> = {
  ...GROUP_LABELS,
  attachments: 'Attachments',
};

export const EDIT_PERMISSION: Record<EditableGroup, Permission> = {
  identity: 'patient:update',
  demographics: 'patient.demographics:update',
};

export const SEX_LABELS: Record<PatientSex, string> = {
  female: 'Female',
  male: 'Male',
  other: 'Other',
  unknown: 'Unknown',
};

const LANGUAGES: Record<string, string> = {
  en: 'English',
  fr: 'French',
  es: 'Spanish',
  'es-MX': 'Spanish (Mexico)',
  ar: 'Arabic',
  zh: 'Chinese',
  pa: 'Punjabi',
  tl: 'Tagalog',
  pl: 'Polish',
  vi: 'Vietnamese',
};
export const languageName = (tag: string) => LANGUAGES[tag] ?? tag;

const MONTHS =
  'January February March April May June July August September October November December';

/** A date without a time, such as a date of birth. Never through `Date`, which would add a zone. */
export function formatDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return `${day} ${MONTHS.split(' ')[(month ?? 1) - 1]} ${year}`;
}

/** What the forms hold: text as typed. Empty means not filled in. */
export type Values = Record<string, string>;
export type Problems = Record<string, string>;

const PROBLEMS: Problems = {
  clinicId: 'Choose a clinic',
  givenName: 'Enter a given name of up to 100 characters',
  familyName: 'Enter a family name of up to 100 characters',
  preferredName: 'Use up to 100 characters',
  dateOfBirth: 'Enter a date of birth between 1900 and today',
  sex: 'Choose one',
  language: 'Choose a language',
};

/** Our words for the fields that a schema or the API found wrong. Theirs are for programmers. */
export function problemsIn(paths: readonly PropertyKey[]): Problems | undefined {
  const names = paths.map(String).filter((name) => name in PROBLEMS);
  if (names.length === 0) return undefined;
  return Object.fromEntries(names.map((name) => [name, PROBLEMS[name]!]));
}

export const problemsFrom = (error: unknown) =>
  error instanceof ApiError
    ? problemsIn(error.problem?.fields?.map((field) => field.path) ?? [])
    : undefined;

interface FieldsProps {
  values: Values;
  problems?: Problems;
  onChange: (name: string, value: string) => void;
}

export function IdentityFields({ values, problems, onChange }: FieldsProps) {
  const field = (name: string) => ({
    value: values[name] ?? '',
    error: problems?.[name],
    onChange: (event: { target: { value: string } }) => onChange(name, event.target.value),
  });
  return (
    <>
      <TextField label="Given name" autoComplete="off" {...field('givenName')} />
      <TextField label="Family name" autoComplete="off" {...field('familyName')} />
      <TextField
        label="Preferred name"
        hint="Only if the patient goes by another name."
        autoComplete="off"
        {...field('preferredName')}
      />
      <TextField label="Date of birth" type="date" autoComplete="off" {...field('dateOfBirth')} />
    </>
  );
}

export function DemographicsFields({ values, problems, onChange }: FieldsProps) {
  const field = (name: string) => ({
    value: values[name] ?? '',
    error: problems?.[name],
    onChange: (event: { target: { value: string } }) => onChange(name, event.target.value),
  });
  // A language recorded elsewhere may not be in our short list. It is offered as it is stored,
  // and stays on offer after another one is chosen, so that the choice can be taken back.
  const [stored] = useState(values.language);
  const languages = { ...LANGUAGES };
  for (const tag of [stored, values.language]) if (tag) languages[tag] = languageName(tag);
  return (
    <>
      <SelectField
        label="Sex"
        hint="As the patient states it. Unknown if not asked."
        {...field('sex')}
      >
        <option value="">Choose</option>
        {Object.entries(SEX_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </SelectField>
      <SelectField label="Preferred language" {...field('language')}>
        <option value="">Choose</option>
        {Object.entries(languages).map(([tag, name]) => (
          <option key={tag} value={tag}>
            {name}
          </option>
        ))}
      </SelectField>
    </>
  );
}
