# Desktop release workflow

In **Build 6529 Desktop**, select the release branch, environment, version,
and flow. Each option works in both environments unless labeled Production only.

## All workflow options

```mermaid
flowchart LR
    accTitle: Classic release workflow options
    accDescr: Build All runs Mac, Windows, and Linux. Staging publishes each platform separately and Production waits for all three. MacOS, Windows, and Linux publish individually. Sign Windows signs existing ZIPs. Publish and Invalidate CloudFront are Production-only.
    Run["Choose a flow"] --> All["Build All"]
    All -->|Staging| StageAll["Build all three in parallel<br/>Publish each update feed as its platform succeeds"]
    All -->|Production| ProdAll["Build all three in parallel<br/>Verify all uploads, then publish the update feeds<br/>Finish with pages, mirrors, and HTML cache invalidation"]
    Run --> Mac["MacOS"] --> MacUpdate["Build, sign, and notarize<br/>Upload Mac installers and update feed"]
    Run --> Win["Windows"] --> WinUpdate["Build unsigned ZIPs and sign installers<br/>Upload Windows installers and update feed"]
    Run --> Sign["Sign Windows"] --> SignUpdate["Sign existing unsigned ZIPs from S3<br/>Upload Windows installers and update feed"]
    Run --> Linux["Linux"] --> LinuxUpdate["Build and upload Linux packages and update feed"]
    Run --> Publish["Publish<br/>Production only"] --> Pages["Read the live platform feeds<br/>Generate pages and Arweave mirrors<br/>Invalidate cached HTML"]
    Run --> Invalidate["Invalidate CloudFront<br/>Production only"] --> Cache["Clear cached HTML pages for the entered version"]
```

Staging runs link to successful installers in the Actions summary. For **Sign
Windows**, dispatch from a trusted release branch at the commit that built the
unsigned ZIPs. Standalone **Publish** reads the version from each live platform
feed, while **Invalidate CloudFront** uses the version entered at dispatch.

## Production Build All in detail

```mermaid
flowchart TD
    accTitle: Classic Production Build All
    accDescr: Mac, Windows, and Linux build in parallel. The update feeds advance only after all three jobs pass and their uploads are verified. Download pages and mirrors follow in a separate job.
    Start["Production · Build All"] --> Mac["macOS · build, sign, notarize, upload"]
    Start --> Windows["Windows · build, sign, upload"]
    Start --> Linux["Linux · build and upload"]
    Mac --> Gate{"All three jobs passed and uploads verified?"}
    Windows --> Gate
    Linux --> Gate
    Gate -->|No| Previous["Previous update feeds stay live"]
    Gate -->|Yes| Update["Back up and advance all three update feeds"]
    Update --> Links["Publish download pages and Arweave mirrors"]
    Links --> Cache["Invalidate cached HTML pages"]
```

The three update feeds are written separately. Use **Re-run failed jobs** on
the same run if a feed write or the download-page and mirror job fails. A feed
retry skips updates already applied and keeps the original rollback copies.
Once any update feed has advanced to that version, a fresh **Build All** run
for the same version stops before uploading replacement artifacts.
