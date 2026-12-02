import test from 'node:test';
import assert from 'node:assert/strict';
import { teamMemberRemovable } from '../socialPlatform.ts';

// S-2 (CM-31): which team rows offer Remove.
const crew = [
  { userId: 'u-lena', role: 'owner' }, { userId: 'u-sana', role: 'member' }, { userId: 'u-theo', role: 'member' },
];

test('a member who does not own the team sees no Remove', () => {
  assert.equal(teamMemberRemovable(crew, 'u-sana', false, 'u-theo'), false);
});

test('the only owner is never offered for removal, and nobody removes themselves here', () => {
  assert.equal(teamMemberRemovable(crew, 'u-lena', true, 'u-lena'), false);
  assert.equal(teamMemberRemovable([...crew, { userId: 'u-mira', role: 'member' }], 'u-mira', true, 'u-lena'), false);
});

test('the owner removes a member, and a second owner once there are two', () => {
  assert.equal(teamMemberRemovable(crew, 'u-lena', true, 'u-sana'), true);
  const twoOwners = [...crew, { userId: 'u-mira', role: 'owner' }];
  assert.equal(teamMemberRemovable(twoOwners, 'u-lena', true, 'u-mira'), true);
});
