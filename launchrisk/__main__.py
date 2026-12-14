"""Command line: python -m launchrisk {train,sync,serve}"""

import argparse
import json
import sys


def main():
    parser = argparse.ArgumentParser(prog="launchrisk", description="Rocket launch failure prediction")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("train", help="train and evaluate the models")
    commands.add_parser("sync", help="download new launches, weather and outcomes")
    serve = commands.add_parser("serve", help="start the dashboard")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--no-sync", action="store_true", help="do not download new data on start")
    args = parser.parse_args()

    if args.command == "train":
        from .train import train
        train()
    elif args.command == "sync":
        from .live import SyncError, sync
        from .train import load_models
        bundle, _ = load_models()
        try:
            print(json.dumps(sync(bundle["production"], bundle["version"]), indent=1))
        except SyncError as error:
            sys.exit(f"Sync failed, saved data unchanged: {error}")
    else:
        import uvicorn
        from .api import create_app
        uvicorn.run(create_app(auto_sync=not args.no_sync), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
