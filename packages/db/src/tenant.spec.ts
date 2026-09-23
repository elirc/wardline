import { scopeArgs, type Models } from './tenant';

const OURS = 'group-a';
const THEIRS = 'group-b';

const scalar = (name: string) => ({ name, kind: 'scalar', type: 'String' });
const relation = (name: string, type: string) => ({ name, kind: 'object', type });
const MODELS: Models = {
  ClinicGroup: { fields: [scalar('id'), scalar('name'), relation('clinics', 'Clinic')] },
  Clinic: {
    fields: [
      scalar('id'),
      scalar('clinicGroupId'),
      { name: 'settings', kind: 'scalar', type: 'Json' },
      relation('clinicGroup', 'ClinicGroup'),
      relation('rooms', 'Room'),
    ],
  },
  Room: { fields: [scalar('id'), scalar('clinicGroupId'), relation('clinic', 'Clinic')] },
};
const scope = (operation: string, args?: unknown, model = 'Clinic') =>
  scopeArgs(MODELS, model, operation, args, OURS);

describe('scopeArgs', () => {
  it('adds the group to reads, and keeps the filter', () => {
    expect(scope('findMany', { where: { status: 'active' } })).toEqual({
      where: { status: 'active', clinicGroupId: OURS },
    });
    expect(scope('count')).toEqual({ where: { clinicGroupId: OURS } });
  });

  it('finds nothing when a query names another group', () => {
    const { where } = scope('findFirst', { where: { clinicGroupId: THEIRS } });
    expect(where).toEqual({ clinicGroupId: THEIRS, AND: [{ clinicGroupId: OURS }] });
  });

  it('knows the group itself by its ID', () => {
    expect(scope('findMany', undefined, 'ClinicGroup')).toEqual({ where: { id: OURS } });
    expect(scope('update', { where: { id: THEIRS }, data: {} }, 'ClinicGroup').where).toEqual({
      id: THEIRS,
      AND: [{ id: OURS }],
    });
    expect(() => scope('create', { data: { name: 'x' } }, 'ClinicGroup')).toThrow('cannot be');
    expect(() => scope('upsert', {}, 'ClinicGroup')).toThrow('cannot be');
  });

  it('sets the group on new rows', () => {
    expect(scope('create', { data: { name: 'x' } }).data).toEqual({
      name: 'x',
      clinicGroupId: OURS,
    });
    expect(scope('createMany', { data: [{ n: 1 }, { n: 2 }] }).data).toEqual([
      { n: 1, clinicGroupId: OURS },
      { n: 2, clinicGroupId: OURS },
    ]);
  });

  it.each([
    ['create', { data: { clinicGroupId: THEIRS } }],
    ['createMany', { data: [{ clinicGroupId: OURS }, { clinicGroupId: THEIRS }] }],
    ['update', { where: { id: '1' }, data: { clinicGroupId: THEIRS } }],
    ['update', { where: { id: '1' }, data: { clinicGroupId: { set: THEIRS } } }],
    ['updateMany', { data: { clinicGroupId: THEIRS } }],
    ['upsert', { where: { id: '1' }, create: { clinicGroupId: THEIRS }, update: {} }],
    ['upsert', { where: { id: '1' }, create: {}, update: { clinicGroupId: THEIRS } }],
    ['update', { data: { rooms: { create: [{ clinicGroupId: THEIRS }] } } }],
    ['update', { data: { rooms: { createMany: { data: [{ clinicGroupId: THEIRS }] } } } }],
  ])('refuses %s into another group: %j', (operation, args) => {
    expect(() => scope(operation, args)).toThrow('another clinic group');
  });

  it.each([
    { rooms: { connect: { id: '1' } } },
    { rooms: { set: [] } },
    { rooms: { disconnect: { id: '1' } } },
    { clinicGroup: { connect: { id: THEIRS } } },
    { rooms: { connectOrCreate: { where: { id: '1' }, create: {} } } },
    { rooms: { create: { clinic: { connect: { id: '1' } } } } },
    { rooms: { update: { where: { id: '1' }, data: { clinic: { connect: { id: '1' } } } } } },
    { rooms: { upsert: { where: {}, create: {}, update: { clinic: { connect: {} } } } } },
  ])('refuses a relation write that picks an existing row: %j', (data) => {
    expect(() => scope('update', { where: { id: '1' }, data })).toThrow('Set the ID column');
  });

  it.each([
    { clinicGroup: { create: { name: 'New' } } },
    { clinicGroup: { upsert: { create: {}, update: {} } } },
    {
      rooms: {
        update: {
          where: { id: '1' },
          data: { clinic: { update: { clinicGroup: { create: {} } } } },
        },
      },
    },
  ])('refuses to create a group around an existing row: %j', (data) => {
    expect(() => scope('update', { where: { id: '1' }, data })).toThrow('cannot be created');
  });

  it('leaves values alone that only look like relation writes', () => {
    const data = { name: { set: 'x' }, settings: { connect: { id: '1' } } };
    expect(scope('update', { where: { id: '1' }, data }).data).toEqual(data);
  });
});
