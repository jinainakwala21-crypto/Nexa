# Custom NexaCloud VLESS Node

Simple Node.js VLESS-over-WebSocket server with custom subscription naming and automatic custom domain support.

## Setup on NexaCloud
1. Upload these files (`package.json`, `server.js`, `.gitignore`, `README.md`) to a new GitHub repository.
2. In **NexaCloud** (`app.nexacloud.online`), click **+ Create New → Project** and import your GitHub repo.
3. Set **Environment Variables**:
   - `UUID`: Your generated UUIDv4 (e.g. `d342d11e-d424-4583-b36e-524ab1f0afa4`)
   - `SUB_NAME`: Your custom subscription/node name (e.g. `MyVPN`)
   - `DOMAIN` *(optional)*: Your custom domain (if omitted, it auto-detects from the request host)
4. Click **Deploy**.
5. In the **Domains** tab on NexaCloud, add your custom domain and point your DNS record to the target shown by NexaCloud.

## Subscription URLs
Open `https://your-domain.com/<UUID>` in a browser to view all links, or import directly:
- **V2Ray / Shadowrocket / DarkTunnel:** `https://your-domain.com/<UUID>?target=v2ray`
- **Clash / Mihomo:** `https://your-domain.com/<UUID>?target=clash`
- **Sing-box:** `https://your-domain.com/<UUID>?target=singbox`
