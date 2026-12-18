# Multiple browser players

One host IPv4 address plus UDP port 9060 is one browser player. Two loopback addresses in the simulator do not prove that a PlayStation accepts two addresses on one PC.

## What the protocol shows

Sources: `GameProtocolClient.kt` (`startListening`), `PcapReplay.kt`, `AssignPlayerIDAndSlotMessage.UDPPortOffset` in `GameMessages.kt`, and the text traces in `docs/`.

| Fact | Evidence |
| --- | --- |
| The console sends replies to the client IPv4 address, port 9060 | `PcapReplay` treats destination port 9060 as server-to-client. The Android client binds its receive socket to `listenPort` 9060. |
| The client's send socket uses an ephemeral port | `DatagramSocket(0, ...)`. The bridge does the same (`bind` port 0). The console does not answer that source port. |
| The 22-byte header has no player, session, or device field | `ProtocolEncoder.buildPacket`. Fragment reassembly and the ACK cursor are keyed only by message id. |
| `UDPPortOffset` is 0 in the classic, Decades, and reconnect traces | `docs/fullgame.txt`, `docs/fullgame-decades.txt`, `docs/reconnect-join-after-next-question-up-to-powerplay.txt`. |
| The Android client never reads `UDPPortOffset` | The field exists on `AssignPlayerIDAndSlotMessage` and is not referenced anywhere else in `app/src`. |
| Several server prompts have no player id | `SessionStateMessage`, category choice, power-play choice, end-of-game fact count. They cannot be split after they arrive on one socket. |

A second source port, a second UID on the same socket, or a second WebSocket on the same address does not give the console a second reply path.

## What the bridge does

`PlayLinkSession.open` binds the receive socket to `localAddress:9060` and the send socket to `localAddress:0`. `EndpointPool` gives each session a distinct address from the host's interfaces, refreshed on every join and status poll. The list is non-loopback RFC1918 IPv4 only. Loopback, public addresses, link-local `169.254/16`, and shared CGNAT space such as `100.64.0.0/10` are left out, and so are virtual or VPN adapters recognised by name (vEthernet, WSL, Hyper-V, VirtualBox, VMware, Tailscale, ZeroTier, Hamachi, Loopback, Bluetooth, docker). The console answers to `<client IP>:9060`, so once the console address is known the pool issues only addresses on the console's subnet (the interface's netmask, /24 when unknown); among those it prefers the address the phone already reached.

When no such address is free, the join asks a `SlotProvisioner` (`playlink/slots.ts`) for one more. If the installer's scheduled tasks exist (`schtasks /Query /TN \KIP-Bridge\AddSlot`), the bridge writes `C:\ProgramData\KIP-Bridge\slot-request.json` (`{"consoleHost":"a.b.c.d"}`), runs the task, sends the phone `{"type":"bridge.progress","code":"adding_slot"}`, and rescans every 500 ms for up to 15 s. Failure is `slot_add_failed` with the task's `lastError` from `slots.json`. Without the tasks (zip install, non-Windows, `KIP_SLOTS=off`) the join gets `slots_unavailable`. Joins run one at a time, so two phones never add more addresses than seats. Six players is the cap (`endpoint_exhausted`). The bridge runs `RemoveSlots` on start and on exit. A freshly added address can still be tentative; a bind that fails with `EADDRNOTAVAIL` is retried up to three times, one second apart. Other bind failures try the next free address and release the failed one. An empty playable list is `no_lan_address`. The first session stays up when a later join is refused.

`session.test.ts` covers that refusal, and it covers `127.0.0.1` and `127.0.0.2` receiving different player ids and different console messages. That is isolation inside the simulator. It is not a PlayStation result.

## What a second phone needs

A second browser player needs a second IPv4 address on the Windows host, each with its own UDP 9060 socket. The installed bridge adds it through the `AddSlot` task (see above); the zip build has no such task and supports one phone. The task itself is `scripts/installer/kip-net.ps1`.

### How the extra addresses work

- Install (one UAC prompt in `KIP-Bridge-Setup.exe`) registers two scheduled tasks, `\KIP-Bridge\AddSlot` and `\KIP-Bridge\RemoveSlots`, running as SYSTEM from `C:\Program Files\KIP-Bridge-Net\kip-net.ps1`. A normal user may run them (`schtasks /Run`) but cannot pass arguments.
- `AddSlot` reads only `slot-request.json`, accepts a dotted RFC1918 IPv4 and nothing else, picks a free address near the top of the console's subnet, and adds it with `New-NetIPAddress -SkipAsSource $true -PolicyStore ActiveStore`. The address is not persistent: it vanishes on reboot. `SkipAsSource` keeps Windows from using it for ordinary outgoing traffic.
- `RemoveSlots` deletes only the addresses recorded in `C:\ProgramData\KIP-Bridge\slots.json`. The bridge runs it on start, and the launcher runs it on **Wyłącz** and on closing the window.
- Limit: 5 extra addresses, so 6 players.

### Risks

- A console may ignore or mishandle several addresses from one PC (UNVERIFIED).
- The address range near the top of the subnet may collide with a device that does not answer ping or ARP; `AddSlot` checks neighbours and pings but cannot rule it out.
- A crash that skips `RemoveSlots` leaves addresses until the next bridge start or reboot.
- Setup.exe is unsigned, so SmartScreen warns.
- The zip build has no tasks: one phone, `slots_unavailable`.

Whether a PlayStation accepts two secondary addresses on one computer is UNVERIFIED. Do not ship that as supported console multiplayer until a capture shows both flows.

One browser through the bridge plus Android Reverse of Power phones on their own addresses matches the layout the protocol already uses. That mix is also UNVERIFIED on hardware.

## Not a workaround

Do not put two UIDs on one 9060 socket. Do not invent a header field. Do not rebind to `9060 + UDPPortOffset` unless a new capture shows a non-zero offset and datagrams arriving on that port.
