import type { RouteObject } from 'react-router';
import type { NavItem } from '../navigation';
import { EditPatientPage } from './EditPatientPage';
import { PatientHistoryPage } from './PatientHistoryPage';
import { PatientPage } from './PatientPage';
import { PatientSearchPage } from './PatientSearchPage';
import { RegisterPatientPage } from './RegisterPatientPage';

export const patientLinks: NavItem[] = [
  { to: '/patients', label: 'Patients', permission: 'patient:search' },
];

export const patientScreens: RouteObject[] = [
  { path: 'patients', element: <PatientSearchPage /> },
  { path: 'patients/new', element: <RegisterPatientPage /> },
  { path: 'patients/:id', element: <PatientPage /> },
  { path: 'patients/:id/edit/:group', element: <EditPatientPage /> },
  { path: 'patients/:id/history', element: <PatientHistoryPage /> },
];
