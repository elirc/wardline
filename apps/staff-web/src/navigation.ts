import type { Permission } from '@wardline/permissions';
import { patientLinks } from './patients';
import { scheduleLinks } from './scheduling';

export interface NavItem {
  to: string;
  label: string;
  /** Hidden from people who do not hold it anywhere. The API still decides. */
  permission?: Permission;
}

/** Each domain adds its own links here, in the order they appear. */
export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Today' },
  ...scheduleLinks,
  ...patientLinks,
];
