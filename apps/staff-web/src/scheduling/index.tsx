import type { RouteObject } from 'react-router';
import type { NavItem } from '../navigation';
import { AppointmentPage } from './AppointmentPage';
import { BookAppointmentPage } from './BookAppointmentPage';
import { DaySchedulePage } from './DaySchedulePage';
import { WeekSchedulePage } from './WeekSchedulePage';

export const scheduleLinks: NavItem[] = [
  { to: '/schedule', label: 'Schedule', permission: 'appointment:read' },
];

export const scheduleScreens: RouteObject[] = [
  { path: 'schedule', element: <DaySchedulePage /> },
  { path: 'schedule/week', element: <WeekSchedulePage /> },
  { path: 'schedule/book', element: <BookAppointmentPage /> },
  { path: 'schedule/appointments/:id', element: <AppointmentPage /> },
];
