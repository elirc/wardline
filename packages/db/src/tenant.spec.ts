import { scopeArgs } from './tenant';

const OURS = 'group-a';
const THEIRS = 'group-b';

describe('scopeArgs', () => {
  it('adds the group to reads, and keeps the filter', () => {
    expect(scopeArgs('findMany', { where: { status: 'active' } }, OURS)).toEqual({
      where: { status: 'active', clinicGroupId: OURS },
    });
    expect(scopeArgs('count', undefined, OURS)).toEqual({ where: { clinicGroupId: OURS } });
  });

  it('finds nothing when a query names another group', () => {
    const { where } = scopeArgs('findFirst', { where: { clinicGroupId: THEIRS } }, OURS);
    expect(where).toEqual({ clinicGroupId: THEIRS, AND: [{ clinicGroupId: OURS }] });
  });

  it('sets the group on new rows', () => {
    expect(scopeArgs('create', { data: { name: 'x' } }, OURS).data).toEqual({
      name: 'x',
      clinicGroupId: OURS,
    });
    expect(scopeArgs('createMany', { data: [{ n: 1 }, { n: 2 }] }, OURS).data).toEqual([
      { n: 1, clinicGroupId: OURS },
      { n: 2, clinicGroupId: OURS },
    ]);
  });

  it.each([
    ['create', { data: { clinicGroupId: THEIRS } }],
    ['createMany', { data: [{ clinicGroupId: OURS }, { clinicGroupId: THEIRS }] }],
    ['update', { where: { id: '1' }, data: { clinicGroupId: THEIRS } }],
    ['updateMany', { data: { clinicGroupId: THEIRS } }],
    ['upsert', { where: { id: '1' }, create: { clinicGroupId: THEIRS }, update: {} }],
    ['upsert', { where: { id: '1' }, create: {}, update: { clinicGroupId: THEIRS } }],
  ])('refuses %s into another group', (operation, args) => {
    expect(() => scopeArgs(operation, args, OURS)).toThrow('another clinic group');
  });
});
