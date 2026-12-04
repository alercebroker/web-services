import matplotlib

matplotlib.use("Agg")

import asyncio
import os
import yaml

import uvicorn


def config_from_yaml():
    """
    Read the config from a yaml file and return a dict.
    The file is expected to be in the root of the app.
    """
    import pathlib

    root_folder = pathlib.Path(__file__).parent.parent.resolve()
    config_file_name = "config.yaml"
    config_file = os.path.join(root_folder, config_file_name)
    if not os.path.exists(config_file):
        raise FileNotFoundError(f"Config file {config_file} not found.")

    with open(config_file, "r") as file:
        config = yaml.safe_load(file)

    return config


def export_env_variables(config_dict: dict):
    if "environment" in config_dict:
        print("Exporting additional environment variables")
        for key, value in config_dict["environment"].items():
            os.environ[key] = str(value)


def export_bucket_config(config_dict: dict):
    """Export the stamp API's S3 buckets (lsst_bucket_name, ...) as LSST_BUCKET_NAME, ...

    Only the keys present: `run` starts every API in one process, so an API without buckets
    must not blank the stamp API's, which it reads on each request.
    """
    for key in ("lsst_bucket_region", "lsst_bucket_name", "ztf_bucket_region", "ztf_bucket_name"):
        if key in config_dict:
            os.environ[key.upper()] = str(config_dict[key])


def export_db_config(db_config: dict):
    # APIs without a database (status_api) have no db_config.
    if not db_config:
        return
    # export db secrets
    os.environ["PSQL_USER"] = db_config["psql_user"]
    os.environ["PSQL_PASSWORD"] = db_config["psql_password"]
    os.environ["PSQL_DATABASE"] = db_config["psql_database"]
    os.environ["PSQL_HOST"] = db_config["psql_host"]
    os.environ["PSQL_PORT"] = str(db_config["psql_port"])

    # psql_schema is used to set the search_path for the database connection.
    # This option is not compatible with pgbouncer in transaction mode.
    if "psql_schema" in db_config:
        os.environ["SCHEMA"] = db_config["psql_schema"]


###
### Define a single entry point for running the API services
### For each api service in the src folder.
###
def run_object():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["object_api"]
    print(f"Running service: object_api with config: {service_config}")
    # Use the sync version of run_service to run the FastAPI app
    run_service(service_config)


def run_lightcurve():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["lightcurve_api"]
    print(f"Running service: lightcurve_api with config: {service_config}")
    run_service(service_config)


def run_magstat():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["magstat_api"]
    print(f"Running service: magstat_api with config: {service_config}")
    run_service(service_config)


def run_classifier():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["classifier_api"]
    print(f"Running service: classifier_api with config: {service_config}")
    run_service(service_config)


def run_probability():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["probability_api"]
    print(f"Running service: probability_api with config: {service_config}")
    run_service(service_config)


def run_crossmatch():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["crossmatch_api"]
    print(f"Running service: crossmatch_api with config: {service_config}")
    run_service(service_config)


def run_stamp():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["stamp_api"]
    export_bucket_config(service_config)
    print(f"Running service: stamp_api with config: {service_config}")
    run_service(service_config)


def run_features():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["features_api"]
    print(f"Running service: features_api with config: {service_config}")
    run_service(service_config)


def run_aladin():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["aladin_api"]
    print(f"Running service: aladin_api with config: {service_config}")
    run_service(service_config)


def run_status():
    config_dict = config_from_yaml()
    service_config = config_dict["services"]["status_api"]
    # Not printed: its environment holds the Prometheus password.
    print("Running service: status_api")
    run_service(service_config)


###
### A function to run all the services configured in the yaml file
###


def run():
    asyncio.run(run_async())


async def run_async():
    """
    read the config from file

    for each service in the config
    run the service with the config dict
    """

    tasks = []
    config_dict = config_from_yaml()

    for service in config_dict["services"].keys():
        service_config = config_dict["services"][service]
        print(f"Creating task for service: {service}")
        tasks.append(asyncio.create_task(async_run_service(service_config)))

    first = asyncio.as_completed(tasks).__next__()
    await first
    for task in tasks:
        task.cancel("Shutting down")


def root_path(config_dict: dict) -> str:
    """The prefix nginx strips before forwarding, so /docs asks for /<api>/openapi.json through it.

    It is the API's package name, which source_folder must be for the app to import.
    """
    return f"/{config_dict['source_folder']}"


async def async_run_service(
    config_dict: dict = {},
):
    print("Running service (async)")
    db_config = config_dict.get("db_config", {})
    uvicorn_config = config_dict.get("uvicorn_config", {})

    server_config = uvicorn.Config(
        # put the db config
        f"{config_dict['source_folder']}.api:app",
        host=config_dict.get("host", "127.0.0.1"),
        port=config_dict["port"],
        root_path=root_path(config_dict),
        workers=uvicorn_config.get("workers", 2),
        reload=config_dict.get("reload", False),
        reload_dirs=[".", "../libs"],
        forwarded_allow_ips=uvicorn_config.get("forwarded_allow_ips", "*"),
        timeout_keep_alive=uvicorn_config.get("timeout_keep_alive", 60),
    )
    server = uvicorn.Server(server_config)
    os.environ["API_URL"] = config_dict["url"]
    export_db_config(db_config)
    export_bucket_config(config_dict)

    export_env_variables(config_dict)

    await server.serve()


def run_service(
    config_dict: dict = {},
):
    """
    Synchronous version of run_service.
    This is useful for running the service in a synchronous context.
    """
    print("Running service (sync)")
    db_config = config_dict.get("db_config", {})

    os.environ["API_URL"] = config_dict["url"]
    export_db_config(db_config)

    export_env_variables(config_dict)

    uvicorn.run(
        f"src.{config_dict['source_folder']}.api:app",
        host=config_dict.get("host", "127.0.0.1"),
        port=config_dict["port"],
        root_path=root_path(config_dict),
        reload=config_dict.get("reload", True),
        reload_dirs=[".", "../libs"],
    )
