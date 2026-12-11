import { describe, expect, it } from 'vitest'
import {
  orbitCameraFromLink,
  orbitCameraLink,
  orbitCameraOf,
  orbitViewStateOf,
} from './orbitCamera'

describe('orbit camera links', () => {
  it('writes the target, zoom and rotations rounded, and reads them back', () => {
    const camera = orbitCameraOf({
      target: [12.345, -6.04, 0.02],
      zoom: -1.23456,
      rotationX: 30.06,
      rotationOrbit: -45.04,
    })
    const link = orbitCameraLink(camera)

    expect(link).toBe('12.3,-6,0,-1.235,30.1,-45')
    expect(orbitCameraFromLink(link)).toEqual({
      target: [12.3, -6, 0],
      zoom: -1.235,
      rotationX: 30.1,
      rotationOrbit: -45,
    })
    expect(orbitViewStateOf(camera)).toEqual({
      target: [12.345, -6.04, 0.02],
      zoom: -1.23456,
      rotationX: 30.06,
      rotationOrbit: -45.04,
    })
  })

  it('reads no camera from a value with too few, too many or unreadable numbers', () => {
    expect(orbitCameraFromLink(undefined)).toBeNull()
    expect(orbitCameraFromLink('1,2,3,4,5')).toBeNull()
    expect(orbitCameraFromLink('1,2,3,4,5,6,7')).toBeNull()
    expect(orbitCameraFromLink('1,2,,4,5,6')).toBeNull()
    expect(orbitCameraFromLink('1,2,x,4,5,6')).toBeNull()
  })

  it('fills what an orbit view state leaves out', () => {
    expect(orbitCameraOf({ target: [1, 2, 3], zoom: 0 })).toEqual({
      target: [1, 2, 3],
      zoom: 0,
      rotationX: 0,
      rotationOrbit: 0,
    })
  })
})
