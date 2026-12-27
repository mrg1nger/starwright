import { createSocket } from 'dgram'
import { hostname, networkInterfaces } from 'os'
import type { HostInfo } from '@shared/types'
import { tailscaleName } from './remote/tailscale'

/** The address this computer uses to reach the network, so not a virtual adapter's (WSL, Hyper-V, Docker). */
function mainAddress(): Promise<string | undefined> {
  return new Promise((done) => {
    const socket = createSocket('udp4')
    const finish = (address?: string): void => {
      socket.close()
      done(address)
    }
    socket.once('error', () => finish())
    // "Connecting" UDP only picks the route; nothing is sent (192.0.2.1 is reserved for documentation).
    socket.connect(53, '192.0.2.1', () => finish(socket.address().address))
  })
}

function firstAddress(): string | undefined {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .find((a) => a.family === 'IPv4' && !a.internal)?.address
}

/** The computer Starwright runs on, for the footer: also right when the screen is on another device. */
export async function hostInfo(): Promise<HostInfo> {
  const [address, dnsName] = await Promise.all([mainAddress(), tailscaleName()])
  return { name: hostname(), address: address ?? firstAddress(), dnsName }
}
