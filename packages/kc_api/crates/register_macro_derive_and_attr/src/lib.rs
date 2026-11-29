extern crate proc_macro;

use proc_macro::TokenStream;
use syn::{parse_macro_input, DeriveInput, ItemFn};

mod add_field;
mod doc_util;
mod expand_struct_selector;
mod generate_decode;
mod generate_emitdata;
mod generate_encode;
mod generate_field_size_checker;
mod generate_query_with_extra;
mod generate_test_root;
mod generate_test_struct;
mod register_struct;

mod parse_type_path;

#[proc_macro]
pub fn insert_svg(attr: TokenStream) -> TokenStream {
    let result = doc_util::insert_svg(attr);
    match result {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_attribute]
pub fn expand_struct_selector(attr: TokenStream, item: TokenStream) -> TokenStream {
    let mut ast = syn::parse_macro_input!(item as ItemFn);
    let result = expand_struct_selector::expand_struct_selector(attr, &mut ast);
    match result {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_attribute]
pub fn register_struct(attr: TokenStream, item: TokenStream) -> TokenStream {
    let ast = syn::parse_macro_input!(item as DeriveInput);
    match register_struct::register_struct(attr, &ast) {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_attribute]
pub fn add_field(attr: TokenStream, item: TokenStream) -> TokenStream {
    let mut ast = syn::parse_macro_input!(item as DeriveInput);
    let result = add_field::add_field(attr, &mut ast);
    match result {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_derive(FieldSizeChecker)]
pub fn generate_field_size_checker(item: TokenStream) -> TokenStream {
    let ast = syn::parse_macro_input!(item as DeriveInput);
    match generate_field_size_checker::generate_field_size_checker(&ast) {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_derive(TraitForTest, attributes(struct_test_case))]
pub fn generate_test_struct(item: TokenStream) -> TokenStream {
    let ast = syn::parse_macro_input!(item as DeriveInput);
    match generate_test_struct::generate_test_struct(&ast) {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_derive(TraitForRoot)]
pub fn generate_test_root(item: TokenStream) -> TokenStream {
    let ast = syn::parse_macro_input!(item as DeriveInput);
    match generate_test_root::generate_test_root(&ast) {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_derive(TraitForEmitData)]
pub fn generate_emitdata(item: TokenStream) -> TokenStream {
    let ast = syn::parse_macro_input!(item as DeriveInput);
    match generate_emitdata::generate_emitdata(&ast) {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_derive(TraitForEncode)]
pub fn generate_encode(item: TokenStream) -> TokenStream {
    let ast = syn::parse_macro_input!(item as DeriveInput);
    match generate_encode::generate_encode(&ast) {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_derive(TraitForDecode)]
pub fn generate_decode(item: TokenStream) -> TokenStream {
    let ast = syn::parse_macro_input!(item as DeriveInput);
    match generate_decode::generate_decode(&ast) {
        Ok(generated) => generated,
        Err(err) => err.to_compile_error().into(),
    }
}

#[proc_macro_derive(QueryWithExtra, attributes(qs))]
pub fn derive_query_with_extra(input: TokenStream) -> TokenStream {
    let input = parse_macro_input!(input as DeriveInput);
    generate_query_with_extra::expand(input)
        .unwrap_or_else(|err| err.to_compile_error())
        .into()
}
