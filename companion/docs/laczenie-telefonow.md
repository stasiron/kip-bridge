# Łączenie kilku telefonów: dlaczego działa i co je psuło

Ten plik opisuje, jak most wpuszcza więcej niż jeden telefon do gry. Opisuje też każdy błąd, przez który działał tylko jeden telefon. Zanim zmienisz coś w łączeniu, przeczytaj go. Testy w `bridge/src/multiphone-guard.test.ts` sprawdzają rzeczy, które są tu opisane.

## Jak to działa

1. **Konsola rozróżnia telefony po adresie IP.** Każdy telefon PlayLink to dla PS4 osobny adres IPv4 z portem UDP 9060. Dwa telefony z tego samego adresu konsola bierze za jeden. Dlatego most nie może wpuścić dwóch telefonów przez jeden adres komputera. Ta zasada jest też w `AGENTS.md`.
2. **Komputer dodaje sobie adres dla każdego kolejnego telefonu.** Pierwszy telefon używa zwykłego adresu komputera (np. 192.168.1.147). Dla drugiego i kolejnych most dodaje komputerowi tymczasowe adresy w tej samej sieci: .250, .249, .248… Każdy telefon dostaje swój. Najwięcej jest 6 graczy.
3. **Adresy dodaje zadanie Windows z prawami administratora.** Most nie ma takich praw. Instalator rejestruje dwa zadania w Harmonogramie zadań, uruchamiane jako SYSTEM:
   - `\KIP-Bridge\AddSlot` dodaje jeden adres;
   - `\KIP-Bridge\RemoveSlots` usuwa wszystkie dodane adresy.
   
   Oba uruchamiają `C:\Program Files\KIP-Bridge-Net\kip-net.ps1`.
4. **Przebieg wejścia drugiego telefonu:**
   - telefon wysyła `bridge.join`;
   - most widzi, że wszystkie adresy są zajęte, i zapisuje adres konsoli do `C:\ProgramData\KIP-Bridge\slot-request.json`;
   - most uruchamia `schtasks /Run /TN \KIP-Bridge\AddSlot`;
   - zadanie dodaje adres i zapisuje go w `slots.json` oraz w `kip-net.log`;
   - most co 0,5 s sprawdza adresy komputera, czekając do 15 s;
   - gdy pojawi się nowy adres, telefon dostaje go i łączy się z konsolą.
   
   Kod: `bridge/src/server.ts` (funkcja z `slots.addSlot`), `bridge/src/playlink/slots.ts`, `scripts/installer/kip-net.ps1`.
5. **Powrót po aparacie, zablokowanym ekranie albo przeładowaniu strony.** Telefon ma stały identyfikator (`kip.deviceUid` w pamięci przeglądarki). Most trzyma sesję tego identyfikatora, gdy strona na chwilę znika. Wysłanie `bridge.join` z tym samym identyfikatorem przypina telefon z powrotem do jego miejsca, bez nowego łączenia z konsolą.

## Błędy, przez które wchodził tylko jeden telefon

| Kiedy | Co było widać | Prawdziwa przyczyna | Naprawa |
| --- | --- | --- | --- |
| 18.12 | Drugi telefon ładuje się w nieskończoność | Gdy most odmówił wejścia, telefon wysyłał tę samą prośbę po każdym zerwaniu połączenia i błąd ginął pod napisem „Łączenie…” | `JOIN_REFUSED_CODES` w `web/app/lib/use-bridge.ts`: po odmowie telefon wraca do ekranu wejścia i pokazuje błąd |
| 18.12 | `no new host address appeared on the console's network` | `kip-net.ps1` podawał `""` jako plik kopii w `[System.IO.File]::Replace`. .NET rzucał wtedy błąd i zadanie AddSlot zawsze kończyło się porażką | `[NullString]::Value` zamiast `""` |
| 18.12 | Telefon po zrobieniu selfie po 30 s wylatuje z gry | Licznik czasu wejścia działał dalej po powrocie z aparatu i zamykał trwającą sesję | `joinedRef` w `use-bridge.ts`: licznik nie zamyka sesji, która już gra |
| 19.12, 16:53 | Znowu `no new host address appeared…` zaraz po nowej instalacji | **Laptop był na baterii (16%) z włączonym oszczędzaniem energii Windows.** Zadanie AddSlot stało w stanie „W kolejce” i nie startowało. Po podłączeniu ładowarki ruszyło od razu i dodało 5 adresów. Zmiany w grze (łączenie w pary, moce) nie miały z tym nic wspólnego | Most sprawdza tryb oszczędzania energii. Telefon dostaje komunikat „podłącz ładowarkę”, a strona z kodem QR pokazuje żółte ostrzeżenie (`bridge/src/energy-saver.ts`) |

| 19.12, 17:51 | Gracz wszedł z selfie, gra „mega długo się ładowała” dla wszystkich i ruszyła dopiero, gdy ten gracz wyszedł (17:54) | Zdjęcie (89 KB = 91 kawałków po 1002 bajty) poszło do konsoli jednym ciągiem. Konsola zgubiła kawałki od 29 w górę i co sekundę prosiła o nie (NACK z mapą brakujących kawałków). Most tylko zapisywał to jako błąd i nic nie wysyłał ponownie, więc konsola czekała na zdjęcie w nieskończoność | `bridge/src/playlink/session.ts`: most pamięta wysłane kawałki do potwierdzenia, na NACK wysyła ponownie dokładnie te brakujące (do 8 razy) i wysyła długie wiadomości w małych porcjach z krótką przerwą. Test: `room.test.ts` „fragments the console NACKs are sent again” |

Uwaga do ostatniego wiersza: bit `n` w 32 bajtach po numerze wiadomości oznacza brakujący kawałek `n` (w logu z 17:51 `000000e0ff…07` = kawałki 29–90). Przy zwykłym ACK te bajty są zerami.

Uwaga do wiersza o baterii: zadanie ma ustawione `DisallowStartIfOnBatteries = false`. Mimo to tryb oszczędzania energii w Windows 11 i tak je wstrzymywał. Ustawienie zadania tego nie omija. Jedyne pewne obejście to ładowarka albo wyłączenie oszczędzania energii.

## Czego nie zmieniać

- Jeden adres IP to jeden telefon. Nie próbuj wpuszczać dwóch telefonów przez jeden adres.
- W `kip-net.ps1` zostaje `[NullString]::Value` w `File.Replace`.
- Nazwy zadań `\KIP-Bridge\AddSlot` i `\KIP-Bridge\RemoveSlots` muszą być takie same w `kip-net.ps1` i w `slots.ts`.
- Zadania działają jako SYSTEM, z kolejką (`MultipleInstances = 1`). Dzięki kolejce dwa telefony wchodzące naraz dostają po jednym adresie.
- `JOIN_REFUSED_CODES` musi zawierać `slot_add_failed`, `slots_unavailable`, `endpoint_exhausted`, `join_timeout` i `connect_timeout`.
- Licznik czasu wejścia nigdy nie zamyka sesji, która już gra (`if (joinedRef.current) return;`).
- Po zeskanowaniu kodu QR telefon czeka w poczekalni na wybór konsoli i „Wejdź do gry”. Sam wchodzi tylko z powrotem na swoje miejsce w trwającej grze (`kip.activeSession` w pamięci przeglądarki, ważne 4 godziny).
- NACK nie jest „błędem do zapisania”: most musi odesłać brakujące kawałki (`resendMissing` w `session.ts`), inaczej jedno zdjęcie zatrzymuje całą grę.
- „Wyrzuć” i „Nowa gra” na stronie komputera (`/host`) działają tylko z tego komputera i wymagają nagłówka `X-KIP-Host: 1`. Telefon po wyrzuceniu wraca do poczekalni i sam nie wchodzi z powrotem.
- **Nie instaluj nowej wersji ani nie restartuj mostu w trakcie gry.** Instalacja wyłącza most i rozłącza wszystkie telefony. Najpierw sprawdź `http://127.0.0.1:8787/api/status`: `sessions.active` musi wynosić 0.

## Co sprawdzić, gdy znowu wchodzi tylko jeden telefon

Wszystkie polecenia tylko czytają, niczego nie zmieniają.

```powershell
# 1. Ile telefonów i adresów widzi most
Invoke-RestMethod http://127.0.0.1:8787/api/status | Select-Object -ExpandProperty sessions

# 2. Czy zadanie AddSlot w ogóle ruszyło (Queued = czeka, np. przez oszczędzanie energii)
Get-ScheduledTask -TaskPath "\KIP-Bridge\" | Get-ScheduledTaskInfo

# 3. Co zrobiło zadanie
Get-Content C:\ProgramData\KIP-Bridge\kip-net.log -Tail 20

# 4. Czy Windows oszczędza energię (On = podłącz ładowarkę)
[void][Windows.System.Power.PowerManager,Windows.System.Power,ContentType=WindowsRuntime]; [Windows.System.Power.PowerManager]::EnergySaverStatus

# 5. Błędy mostu z dzisiaj
Get-Content "$env:LOCALAPPDATA\KIP-Bridge\logs\bledy-$(Get-Date -Format yyyy-MM-dd).log" -Tail 30
```

Jak czytać wyniki:
- zadanie w stanie `Queued`, a oszczędzanie energii `On` → podłącz ładowarkę;
- w `kip-net.log` jest `error:` → przyczyna jest w tym wpisie;
- nie ma zadań `\KIP-Bridge\…` → zainstaluj most jeszcze raz przez `KIP-Bridge-Setup.exe`, gdy nikt nie gra.
