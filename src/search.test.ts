import { describe, expect, it } from 'vitest'
import { buildingData as data } from './data'
import { roomsOfTypes, search } from './search'

describe('search', () => {
  it('finds a room number with or without the dash', () => {
    for (const q of ['1-502', '1502', '1 502']) {
      expect(search(q, data).rooms.some((r) => r.number === '1-502'), q).toBe(true)
    }
  })

  it('matches all words in any order when the phrase is missing', () => {
    const rooms = search('  LAB   computer ', data).rooms
    expect(rooms.map((r) => r.number)).toContain('1-301')
    expect(rooms.some((r) => r.number === '1-302')).toBe(false)
    expect(search('lab zzzz', data).rooms).toEqual([])
  })

  it('matches a room number and a word across fields', () => {
    expect(search('1-303 computer', data).rooms.map((r) => r.number)).toEqual(['1-303'])
  })

  it('keeps phrase matches ahead of the word fallback', () => {
    const extra = { ...data.rooms[0]!, id: 'extra', name: 'Lab Computer' }
    const result = search('computer lab', { ...data, rooms: [...data.rooms, extra] })
    expect(result.rooms).toEqual(search('computer lab', data).rooms)
  })

  it('is case-insensitive and ranks exact numbers first', () => {
    const rooms = search('1-502', data).rooms
    expect(rooms[0]?.number).toBe('1-502')
  })

  it('finds rooms by alias and Thai name', () => {
    expect(search('toilet', data).rooms.some((r) => r.type === 'restroom')).toBe(true)
    expect(search('คาเฟ่', data).rooms.some((r) => r.type === 'foodservice')).toBe(true)
  })

  it('finds departments by name and by their rooms', () => {
    expect(search('bcet', data).departments.map((d) => d.id)).toContain('d-bcet')
    expect(search('school', data).departments.length).toBeGreaterThan(0)
  })

  it('returns nothing for an empty or unknown query', () => {
    expect(search('  ', data).rooms).toEqual([])
    expect(search('zzzz', data).rooms).toEqual([])
  })

  it('lists rooms by type', () => {
    const rooms = roomsOfTypes(['restroom'], data)
    expect(rooms.length).toBe(data.rooms.filter((r) => r.type === 'restroom').length)
    expect(rooms.length).toBeGreaterThan(3)
    expect(rooms.every((r) => r.type === 'restroom')).toBe(true)
  })
})
