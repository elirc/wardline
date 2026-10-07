import { canAnywhere, canAtClinic, grantFor, type Subject } from './access';
import { pickFieldGroups } from './fields';
import { PERMISSIONS, type ServiceClientPermission } from './policy';

const NORTH = 'north';
const SOUTH = 'south';
const staff = (...clinicRoles: Extract<Subject, { kind: 'staff' }>['clinicRoles']): Subject => ({
  kind: 'staff',
  clinicRoles,
});

describe('access', () => {
  it('keeps a role at the clinic where it is held', () => {
    const nurse = staff({ clinicId: NORTH, role: 'nurse' });
    expect(canAtClinic(nurse, 'visit-note:read', NORTH)).toBe(true);
    expect(canAtClinic(nurse, 'visit-note:read', SOUTH)).toBe(false);
  });

  it('does not mix roles held at different clinics', () => {
    const both = staff({ clinicId: NORTH, role: 'nurse' }, { clinicId: SOUTH, role: 'front_desk' });
    expect(grantFor(both, 'visit-note:read').clinicIds).toEqual([NORTH]);
    expect(grantFor(both, 'patient.insurance:read').clinicIds).toEqual([SOUTH]);
  });

  it('adds up roles held at the same clinic', () => {
    const both = staff(
      { clinicId: NORTH, role: 'clinic_admin' },
      { clinicId: NORTH, role: 'physician' },
    );
    expect(canAtClinic(both, 'visit-note:read', NORTH)).toBe(true);
    expect(canAtClinic(both, 'staff:manage', NORTH)).toBe(true);
  });

  it('keeps "own" apart from the whole clinic', () => {
    const physician = staff({ clinicId: NORTH, role: 'physician' });
    expect(grantFor(physician, 'visit-note:sign')).toMatchObject({
      clinicIds: [],
      ownClinicIds: [NORTH],
    });
    expect(canAtClinic(physician, 'visit-note:sign', NORTH)).toBe(false);
  });

  it('gives nothing to staff without a role', () => {
    expect(PERMISSIONS.filter((permission) => canAnywhere(staff(), permission))).toEqual([]);
  });

  it('keeps system admins out of patient records', () => {
    const allowed = PERMISSIONS.filter((permission) =>
      canAnywhere({ kind: 'operator' }, permission),
    );
    expect(allowed).toEqual([
      'audit-event:search',
      'clinic:read',
      'clinic:update',
      'clinic.time-zone:update',
      'staff:read',
      'staff:manage',
      'service-client:manage',
      'partner-connection:manage',
    ]);
  });

  it('gives an API key only what it was issued with', () => {
    const client: Subject = { kind: 'service', permissions: ['clinic:read'] };
    expect(canAnywhere(client, 'clinic:read')).toBe(true);
    expect(canAnywhere(client, 'report.operations:read')).toBe(false);
  });

  it('ignores a permission that no API key may carry, even when the key lists it', () => {
    const permissions = ['visit-note:read', 'clinic:read'] as unknown as ServiceClientPermission[];
    const client: Subject = { kind: 'service', permissions };
    expect(canAnywhere(client, 'visit-note:read')).toBe(false);
    expect(canAnywhere(client, 'clinic:read')).toBe(true);
  });
});

describe('field groups', () => {
  const record = { identity: 1, contact: 2, demographics: 3, insurance: 4, allergies: 5 };

  it('shows the front desk everything except allergies', () => {
    const desk = staff({ clinicId: NORTH, role: 'front_desk' });
    const { shown, withheld } = pickFieldGroups(record, (p) => canAtClinic(desk, p, NORTH));
    expect(shown).toEqual({ identity: 1, contact: 2, demographics: 3, insurance: 4 });
    expect(withheld).toEqual(['allergies']);
  });

  it('names every group when nothing is allowed', () => {
    const { shown, withheld } = pickFieldGroups(record, () => false);
    expect(shown).toEqual({});
    expect(withheld).toHaveLength(5);
  });
});
