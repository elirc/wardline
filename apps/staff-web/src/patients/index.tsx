import type { RouteObject } from 'react-router';
import type { NavItem } from '../navigation';
import { PatientPage } from './PatientPage';
import { PatientSearchPage } from './PatientSearchPage';

export const patientLinks: NavItem[] = [
  { to: '/patients', label: 'Patients', permission: 'patient:search' },
];

export const patientScreens: RouteObject[] = [
  { path: 'patients', element: <PatientSearchPage /> },
  { path: 'patients/:id', element: <PatientPage /> },
];
