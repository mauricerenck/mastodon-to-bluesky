# Mastodon to Bluesky

Crosspost from Mastodon to Bluesky

![GitHub release](https://img.shields.io/github/release/mauricerenck/mastodon-to-bluesky.svg?maxAge=1800) ![License](https://img.shields.io/github/license/mashape/apistatus.svg)

This script polls your Mastodon account and crossposts your toots to your Bluesky account. It uses the Mastodon API and the Bluesky API to achieve this. The script is written in Typescript and can be run on your local machine or on a server.

## Coverage

| Statements                  | Branches                | Functions                 | Lines             |
| --------------------------- | ----------------------- | ------------------------- | ----------------- |
| ![Statements](https://img.shields.io/badge/statements-100%25-brightgreen.svg?style=flat) | ![Branches](https://img.shields.io/badge/branches-100%25-brightgreen.svg?style=flat) | ![Functions](https://img.shields.io/badge/functions-100%25-brightgreen.svg?style=flat) | ![Lines](https://img.shields.io/badge/lines-100%25-brightgreen.svg?style=flat) |

## Installation

You can run the script directly using [NodeJS](https://www.nodejs.org) or you can use our Docker image.

### Direct

- Clone this repository and install the dependencies:

```bash
git clone https://github.com/mauricerenck/mastodon-to-bluesky.git
cd mastodon-to-bluesky
npm install
```

- [set environment variables](#configuration)
- run the script:

    ```bash
    npm run build
    npm run start
    ```

### Docker 🐳

#### Build Image

```bash
docker build -t mastodon-to-bluesky .

# optional with Node version
docker build --build-arg NODE_VERSION=24 -t mastodon-to-bluesky .
```

#### Compose

- *Docker* and *Docker Compose* should installed
- copy [docker-compose.yml](https://github.com/mauricerenck/mastodon-to-bluesky/blob/main/docker-compose.yml) to your local machine
- change environment variables
- start via `docker compose up -d`
- stop via `docker compose down`

## Configuration

Create a `.env` file in the root directory of the project and add the following variables:

```bash
MASTODON_INSTANCE=https://mastodon.instance
MASTODON_USER=username
BLUESKY_ENDPOINT=https://bsky.social
BLUESKY_HANDLE=USERNAME.bsky.social
BLUESKY_PASSWORD=PASSWORD
BLUESKY_MAX_POST_LENGTH=300
INTERVAL_MINUTES=5
LOG_LEVEL=info
MAX_POST_ATTEMPTS=5
IGNORE_TAGS=tag1,tag2
```

`INTERVAL_MINUTES` controls the polling interval in minutes (1–1440).

`BLUESKY_MAX_POST_LENGTH` (default `300`) is the maximum length of a single Bluesky post. Longer toots are split into a thread. Values above Bluesky's limit of 300 are reduced to 300, values below 50 are raised to 50; a warning is logged in both cases.

`MAX_POST_ATTEMPTS` (default `5`) limits how often posting a single toot is retried. A failed toot is retried in the next polling cycle; newer toots wait until it succeeds. After the configured number of failed attempts the toot is skipped so that a permanent error does not block all following toots. The counter lives in memory and is reset on restart. If a long toot was only partially published when it is skipped, the published parts stay on Bluesky and later replies are attached to the last published part.

Replies to your own toots are only crossposted when they directly follow the toot they reply to. Replies that don't are skipped and logged with the message `Skipping reply that does not directly follow its parent status`.

## Persisted state

The script stores its processing state in the `data/` directory:

- `lastProcessedPostId.txt` stores the `createdAt` timestamp and Mastodon `id` of the newest processed post. Existing numeric values from older versions are migrated automatically.
- `threadState.json` maps Mastodon status IDs to their Bluesky thread root and current parent. While a long toot that is split into several Bluesky posts is only partially published, its entry additionally stores `completedParts` and the split `parts`, so a retry continues with the missing parts instead of posting the first ones again, even if the toot was edited in the meantime.

Both files are created automatically when they do not exist. They are read once at startup and then kept in memory. If writing them fails (for example because the disk is full), the error is logged, the in-memory state is used so nothing is posted twice, and the write is retried in the next polling cycle. A missing `threadState.json` is initialized as an empty state, so new root posts can still be published. A Mastodon reply whose parent is not known in the thread state (for example because the parent was posted by an older version) is published as a new Bluesky thread.

Keep the `data/` directory persistent across restarts. The provided Docker Compose configuration mounts it to a named volume for this purpose.

---

For more details see: <https://maurice-renck.de/hub/tooling/crosspost-from-mastodon-to-bluesky>
